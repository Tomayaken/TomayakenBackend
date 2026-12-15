import { type Executor, getDb } from "../db/client.js";
import { AppError } from "../errors/app-error.js";
import { ageGroup } from "../lib/age-group.js";
import {
  type ArrivalCounts,
  aggregateArrivals,
  type Coverage,
  computeCoverage,
  correctedCount,
  emptyArrivalCounts,
  FORECAST_PARAMS,
  forecastHousehold,
  type HouseholdEstimate,
  isUsablePoint,
  type LocationPoint,
  type Tracker,
  wasForecasted,
} from "../lib/arrival-forecast.js";
import {
  estimateTargetCounts,
  type PersonAttributes,
  planTransfers,
  requiredQuantity,
  type ShelterPopulation,
} from "../lib/supply-forecast.js";
import * as checkinRepository from "../repositories/checkin-repository.js";
import * as disasterRepository from "../repositories/disaster-repository.js";
import * as locationRepository from "../repositories/location-repository.js";
import type { ShelterRow } from "../repositories/shelter-repository.js";
import * as shelterRepository from "../repositories/shelter-repository.js";
import * as supplyRepository from "../repositories/supply-repository.js";
import type { UserRow } from "../repositories/user-repository.js";
import * as userRepository from "../repositories/user-repository.js";

/** 位置の保持期間の始まり。これより前に測位した点は使わない */
function retentionCutoff(now: Date) {
  return new Date(now.getTime() - FORECAST_PARAMS.retentionMinutes * 60_000);
}

/** 位置の点を利用者ごとにまとめる */
function groupTrackers(
  rows: locationRepository.LocationPointRow[],
): Map<string, LocationPoint[]> {
  const byUser = new Map<string, LocationPoint[]>();
  for (const { userId, householdId: _, ...point } of rows) {
    const list = byUser.get(userId) ?? [];
    list.push(point);
    byUser.set(userId, list);
  }
  return byUser;
}

export type LocationPointInput = {
  latitude: number;
  longitude: number;
  accuracy: number;
  speed?: number | null;
  heading?: number | null;
  isMocked?: boolean;
  recordedAt: string;
};

/**
 * 到着予測に使う位置を受け取る（POST /me/locations）。
 * activeな災害がない、または本人が滞在中なら保存せず tracking: false を返す。
 */
export async function recordLocations(
  user: UserRow,
  input: { points: LocationPointInput[]; declaredShelterId?: string | null },
) {
  const db = getDb();
  const declaredShelterId = input.declaredShelterId ?? null;
  if (
    declaredShelterId &&
    !(await shelterRepository.existsById(db, declaredShelterId))
  ) {
    throw new AppError("SHELTER_NOT_FOUND");
  }
  const now = new Date();
  const rows = input.points
    .map((p) => ({ ...p, recordedAt: new Date(p.recordedAt) }))
    .filter((p) => isUsablePoint(p, now))
    .map((p) => ({
      userId: user.id,
      declaredShelterId,
      latitude: p.latitude,
      longitude: p.longitude,
      accuracy: p.accuracy,
      speed: p.speed ?? null,
      heading: p.heading ?? null,
      recordedAt: p.recordedAt,
    }));
  // チェックイン（checkin-service.ts の checkIn）と同じ順に、世帯の行 → activeな災害の行をロックする。
  // 同時に来たチェックインの後に、滞在中の人の点が保存されないようにする。
  // 災害の終了は FOR SHARE のロックを待つので、終了の全削除の後に点が残ることもない。
  return db.transaction(async (tx) => {
    await userRepository.lockHousehold(tx, user.householdId);
    const disaster = await disasterRepository.findActive(tx, "share");
    if (!disaster) return { tracking: false, acceptedCount: 0 };
    const stays = await checkinRepository.findActiveByUsers(tx, [user.id]);
    if (stays.length > 0) return { tracking: false, acceptedCount: 0 };

    await locationRepository.insertPoints(tx, rows);
    await locationRepository.deleteOlderThan(tx, user.id, retentionCutoff(now));
    return { tracking: true, acceptedCount: rows.length };
  });
}

/**
 * チェックインする世帯が、着く前にその避難所の予測に入っていたか（checkins.was_forecasted）。
 * チェックインのトランザクションの中から、まだ誰も新しくチェックインしていない時点で呼ぶ。
 */
export async function wasHouseholdForecasted(
  db: Executor,
  memberIds: string[],
  shelterId: string,
  now: Date,
): Promise<boolean> {
  const stays = await checkinRepository.findActiveByUsers(db, memberIds);
  const checkedIn = new Set(stays.map((s) => s.userId));
  const unchecked = memberIds.filter((id) => !checkedIn.has(id));
  const rows = await locationRepository.findSince(
    db,
    retentionCutoff(now),
    unchecked,
  );
  if (rows.length === 0) return false;
  const trackers: Tracker[] = [...groupTrackers(rows)].map(
    ([userId, points]) => ({ userId, points }),
  );
  const shelters = await shelterRepository.findAllLocations(db);
  return wasForecasted(trackers, shelterId, shelters, now);
}

/** チェックインの実績がないときのカバー率（初期値） */
function defaultCoverage(): Coverage {
  return {
    rate: FORECAST_PARAMS.coverageDefaultRate,
    source: "default",
    sampleSize: 0,
  };
}

type Member = Awaited<
  ReturnType<typeof userRepository.findByHouseholdIds>
>[number];

/** 予測の計算に使うデータと、世帯ごとの推定結果 */
async function loadArrivalForecast(db: Executor, now: Date) {
  const disaster = await disasterRepository.findActive(db);
  const shelters = await shelterRepository.findAll(db);
  const shelterIds = shelters.map((s) => s.id);
  if (!disaster) {
    return {
      disaster,
      shelters,
      estimates: [] as HouseholdEstimate[],
      members: new Map<string, Member>(),
      counts: new Map(shelterIds.map((id) => [id, emptyArrivalCounts()])),
      coverages: new Map(shelterIds.map((id) => [id, defaultCoverage()])),
    };
  }

  const rows = await locationRepository.findSince(db, retentionCutoff(now));
  const pointsByUser = groupTrackers(rows);
  const householdIds = [...new Set(rows.map((r) => r.householdId))];
  const memberRows = await userRepository.findByHouseholdIds(db, householdIds);
  const stays = await checkinRepository.findActiveByUsers(
    db,
    memberRows.map((m) => m.id),
  );
  const checkedIn = new Set(stays.map((s) => s.userId));

  const estimates: HouseholdEstimate[] = [];
  for (const householdId of householdIds) {
    const unchecked = memberRows.filter(
      (m) => m.householdId === householdId && !checkedIn.has(m.id),
    );
    const trackers = unchecked.flatMap((m) => {
      const points = pointsByUser.get(m.id);
      return points ? [{ userId: m.id, points }] : [];
    });
    const destination = forecastHousehold(trackers, shelters, now);
    if (destination) {
      estimates.push({ ...destination, memberIds: unchecked.map((m) => m.id) });
    }
  }

  const tallies = await checkinRepository.tallyByShelter(db, disaster.id);
  const overall = tallies.reduce(
    (sum, t) => ({
      total: sum.total + t.total,
      forecasted: sum.forecasted + t.forecasted,
    }),
    { total: 0, forecasted: 0 },
  );
  const coverages = new Map(
    shelterIds.map((id) => {
      const tally = tallies.find((t) => t.shelterId === id) ?? {
        total: 0,
        forecasted: 0,
      };
      return [id, computeCoverage(tally, overall)];
    }),
  );
  return {
    disaster,
    shelters,
    estimates,
    members: new Map(memberRows.map((m) => [m.id, m])),
    counts: aggregateArrivals(estimates, shelterIds),
    coverages,
  };
}

function toShelterSummary(row: ShelterRow, currentOccupancy: number) {
  return {
    id: row.id,
    name: row.name,
    capacity: row.capacity,
    currentOccupancy,
    isOverCapacity: currentOccupancy > row.capacity,
  };
}

function window(observed: number, coverage: Coverage) {
  return { observed, estimated: correctedCount(observed, coverage.rate) };
}

function arrivalItem(
  shelter: ShelterRow,
  counts: ArrivalCounts,
  coverage: Coverage,
) {
  return {
    shelter: toShelterSummary(shelter, shelter.currentOccupancy),
    coverage,
    within30Min: window(counts.within30Min, coverage),
    within60Min: window(counts.within60Min, coverage),
    within180Min: window(counts.within180Min, coverage),
    byMethod: {
      nearby: counts.byMethod.nearby,
      declared: counts.byMethod.declared,
      heading: counts.byMethod.heading,
      osHeading: counts.byMethod.os_heading,
      paused: counts.byMethod.paused,
    },
  };
}

/** 避難所ごとの到着予測（GET /admin/forecast/arrivals） */
export async function getArrivalForecast() {
  const now = new Date();
  const { disaster, shelters, counts, coverages } = await loadArrivalForecast(
    getDb(),
    now,
  );
  return {
    disasterId: disaster?.id ?? null,
    calculatedAt: now.toISOString(),
    items: shelters.map((shelter) =>
      arrivalItem(
        shelter,
        counts.get(shelter.id) ?? emptyArrivalCounts(),
        coverages.get(shelter.id) ?? defaultCoverage(),
      ),
    ),
  };
}

function toPerson(
  row: Pick<Member, "gender" | "birthYearMonth" | "careNeeds">,
  now: Date,
): PersonAttributes {
  return {
    ageGroup: ageGroup(row.birthYearMonth, now),
    gender: row.gender,
    careNeeds: row.careNeeds,
  };
}

/** 避難所ごとの物資の過不足と移送の提案（GET /admin/forecast/supplies） */
export async function getSupplyForecast(days: number) {
  const now = new Date();
  const db = getDb();
  const forecast = await loadArrivalForecast(db, now);
  const { disaster, shelters, estimates, members, counts, coverages } =
    forecast;
  const supplies = await supplyRepository.findAllSupplies(db);
  const stockRows = await supplyRepository.findAllStock(db);
  const stayers = disaster
    ? await checkinRepository.findStayersInDisaster(db, disaster.id)
    : [];

  const stock = new Map(
    stockRows.map((r) => [`${r.shelterId}:${r.supplyId}`, r.quantity]),
  );
  const populations: ShelterPopulation[] = shelters.map((shelter) => {
    const within180 = counts.get(shelter.id)?.within180Min ?? 0;
    const coverage = coverages.get(shelter.id);
    return {
      shelterId: shelter.id,
      currentOccupancy: disaster ? shelter.currentOccupancy : 0,
      stayers: stayers
        .filter((s) => s.shelterId === shelter.id)
        .map((s) => ({ ...toPerson(s, now), registeredBy: s.registeredBy })),
      forecastMembers: estimates
        .filter((e) => e.shelterId === shelter.id)
        .flatMap((e) => e.memberIds)
        .flatMap((id) => {
          const member = members.get(id);
          return member ? [toPerson(member, now)] : [];
        }),
      observed: within180,
      estimated: coverage ? correctedCount(within180, coverage.rate) : 0,
    };
  });
  const populationById = new Map(populations.map((p) => [p.shelterId, p]));
  const names = new Map(shelters.map((s) => [s.id, s.name]));

  const perShelter = new Map<
    string,
    {
      supply: (typeof supplies)[number];
      targetCount: number;
      currentStock: number;
      required: number;
      balance: number;
    }[]
  >(shelters.map((s) => [s.id, []]));
  const transfers = [];
  for (const supply of supplies) {
    const targets = estimateTargetCounts(
      {
        ageGroups: supply.targetAgeGroups,
        genders: supply.targetGenders,
        careNeeds: supply.targetCareNeeds,
      },
      populations,
    );
    const balances = shelters.map((shelter) => {
      const targetCount = targets.get(shelter.id) ?? 0;
      const currentStock = stock.get(`${shelter.id}:${supply.id}`) ?? 0;
      const required = requiredQuantity(targetCount, supply, days);
      const balance = currentStock - required;
      perShelter
        .get(shelter.id)
        ?.push({ supply, targetCount, currentStock, required, balance });
      return {
        shelterId: shelter.id,
        latitude: shelter.latitude,
        longitude: shelter.longitude,
        balance,
      };
    });
    for (const plan of planTransfers(balances)) {
      transfers.push({
        supply: { id: supply.id, name: supply.name, unit: supply.unit },
        fromShelter: {
          id: plan.fromShelterId,
          name: names.get(plan.fromShelterId) ?? "",
        },
        toShelter: {
          id: plan.toShelterId,
          name: names.get(plan.toShelterId) ?? "",
        },
        quantity: plan.quantity,
        distanceMeters: plan.distanceMeters,
      });
    }
  }

  return {
    disasterId: disaster?.id ?? null,
    calculatedAt: now.toISOString(),
    days,
    shelters: shelters.map((shelter) => {
      const population = populationById.get(shelter.id);
      return {
        shelter: toShelterSummary(shelter, population?.currentOccupancy ?? 0),
        forecastArrivals: population?.estimated ?? 0,
        supplies: (perShelter.get(shelter.id) ?? []).map((item) => ({
          supply: {
            id: item.supply.id,
            name: item.supply.name,
            unit: item.supply.unit,
            consumptionType: item.supply.consumptionType,
            quantityPerPerson: item.supply.quantityPerPerson,
          },
          targetCount: item.targetCount,
          currentStock: item.currentStock,
          required: item.required,
          balance: item.balance,
        })),
      };
    }),
    transfers,
  };
}
