import { join } from "node:path";
import {
  CfnOutput,
  Duration,
  Fn,
  RemovalPolicy,
  Stack,
  type StackProps,
} from "aws-cdk-lib";
import * as apigwv2 from "aws-cdk-lib/aws-apigatewayv2";
import { HttpJwtAuthorizer } from "aws-cdk-lib/aws-apigatewayv2-authorizers";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import type * as cognito from "aws-cdk-lib/aws-cognito";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as nodejs from "aws-cdk-lib/aws-lambda-nodejs";
import * as logs from "aws-cdk-lib/aws-logs";
import * as rds from "aws-cdk-lib/aws-rds";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import type { Construct } from "constructs";

/** リポジトリのルート（Lambda のコードと package-lock.json がある場所） */
const REPO_ROOT = join(import.meta.dirname, "..", "..");

const DB_NAME = "tomayaken";
/** マスターユーザー。パスワードで入る。使うのはマイグレーションの Lambda だけ */
const DB_USER = "tomayaken";
/** API の Lambda が使うユーザー。IAM 認証だけで入り、表の読み書きしかできない */
const DB_APP_USER = "tomayaken_app";

export type TomayakenStackProps = StackProps & {
  /** CloudFront（管理画面）のほかに CORS で許可する Origin。例: ローカルの Vite */
  extraCorsOrigins?: string[];
  /**
   * API の Lambda の同時実行数の上限（予約）。1 つの実行環境が DB に 1 本ずつ接続するので、
   * DB への接続数もこれで上限が決まる。db.t4g.micro の接続数の上限（100 本前後）に収める。
   * 新しいアカウントは同時実行数がアカウント全体で 10 しかなく、そのままでも接続は 10 本までに
   * 収まる。その状態では予約ができない（予約しない分を 10 残す決まり）ので、既定では付けない。
   * 上限を引き上げたら、例えば 20 を指定する
   */
  apiConcurrency?: number;
  /** 運営者のユーザープールとクライアント（lib/auth-stack.ts）。管理者APIの JWT の検証に使う */
  userPool: cognito.IUserPool;
  userPoolClient: cognito.IUserPoolClient;
};

/**
 * 本番環境（docs/infrastructure.md「IaC（AWS CDK）」）。AWS の無料プランで作れる範囲で組む。
 * 発表の日とテストのときだけ cdk deploy で作り、使い終わったら cdk destroy で消す。
 * DB・S3 は削除時にデータごと消える設定にしている。
 */
export class TomayakenStack extends Stack {
  constructor(scope: Construct, id: string, props: TomayakenStackProps) {
    super(scope, id, props);

    // --- ネットワーク: Private Isolated サブネットだけ（NAT Gateway なし） ---
    // RDS のサブネットグループに 2 AZ 必要なので maxAzs は 2
    const vpc = new ec2.Vpc(this, "Vpc", {
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [
        {
          name: "isolated",
          subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
          cidrMask: 24,
        },
      ],
    });
    const isolated = { subnetType: ec2.SubnetType.PRIVATE_ISOLATED };

    // Lambda の通信先は RDS だけ（外へは出られない）
    const lambdaSg = new ec2.SecurityGroup(this, "LambdaSecurityGroup", {
      vpc,
      description: "Tomayaken Lambda functions",
      allowAllOutbound: false,
    });
    const dbSg = new ec2.SecurityGroup(this, "DatabaseSecurityGroup", {
      vpc,
      description: "Tomayaken RDS (PostgreSQL from Lambda only)",
      allowAllOutbound: false,
    });

    // --- DB: RDS for PostgreSQL ---
    // マスターのパスワードは英数字だけにする。DATABASE_URL に埋め込むので、
    // URL で特別な意味を持つ文字（@ / : ? # % など）を避ける。
    // excludeCharacters で記号を全部除くと、Secrets Manager が「各種類の文字を最低1文字含める」
    // 既定のせいで生成に失敗するので、excludePunctuation を使う（そのため Secret を自分で作る）
    const dbSecret = new secretsmanager.Secret(this, "DatabaseSecret", {
      description: "Tomayaken RDS master credentials",
      generateSecretString: {
        secretStringTemplate: JSON.stringify({ username: DB_USER }),
        generateStringKey: "password",
        passwordLength: 32,
        excludePunctuation: true,
      },
      removalPolicy: RemovalPolicy.DESTROY,
    });
    // 無料プランの対象（db.t4g.micro・Single-AZ）。Aurora は無料プランでは作れず、
    // RDS Proxy は無料プランの対象外なので使わない（docs/infrastructure.md「DB接続」）
    const db = new rds.DatabaseInstance(this, "Database", {
      engine: rds.DatabaseInstanceEngine.postgres({
        version: rds.PostgresEngineVersion.VER_17,
      }),
      instanceType: ec2.InstanceType.of(
        ec2.InstanceClass.T4G,
        ec2.InstanceSize.MICRO,
      ),
      vpc,
      vpcSubnets: isolated,
      securityGroups: [dbSg],
      multiAz: false,
      publiclyAccessible: false,
      databaseName: DB_NAME,
      credentials: rds.Credentials.fromSecret(dbSecret),
      // API の Lambda は IAM 認証で入る
      iamAuthentication: true,
      allocatedStorage: 20,
      storageEncrypted: true,
      // 使い終わったら消す前提なのでバックアップは取らず、削除時にデータごと消す
      backupRetention: Duration.days(0),
      deleteAutomatedBackups: true,
      deletionProtection: false,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    db.connections.allowDefaultPortFrom(lambdaSg, "Lambda to PostgreSQL");

    // マイグレーションの Lambda だけがマスターのパスワードで入る。
    // Lambda は Secrets Manager に接続できない（NAT も VPC Endpoint もない）ので、
    // デプロイ時に CloudFormation の動的参照で値を埋め込む（docs/infrastructure.md「環境変数」）
    const databaseUrl = Fn.join("", [
      `postgresql://${DB_USER}:`,
      dbSecret.secretValueFromJson("password").unsafeUnwrap(),
      "@",
      db.dbInstanceEndpointAddress,
      ":",
      db.dbInstanceEndpointPort,
      // RDS の PostgreSQL は SSL 必須。VPC 内の通信なので証明書の検証は省く
      `/${DB_NAME}?sslmode=no-verify`,
    ]);

    // --- 管理画面: S3 + CloudFront ---
    const adminWebBucket = new s3.Bucket(this, "AdminWebBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    // SPA なので、存在しないパスも index.html を返してクライアントのルーターに任せる
    const spaFallback = (httpStatus: number): cloudfront.ErrorResponse => ({
      httpStatus,
      responseHttpStatus: 200,
      responsePagePath: "/index.html",
      ttl: Duration.seconds(0),
    });
    const distribution = new cloudfront.Distribution(
      this,
      "AdminWebDistribution",
      {
        defaultBehavior: {
          origin:
            origins.S3BucketOrigin.withOriginAccessControl(adminWebBucket),
          viewerProtocolPolicy:
            cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        },
        defaultRootObject: "index.html",
        errorResponses: [spaFallback(403), spaFallback(404)],
      },
    );
    const adminWebUrl = `https://${distribution.distributionDomainName}`;
    const corsOrigins = [adminWebUrl, ...(props.extraCorsOrigins ?? [])];

    // --- Lambda ---
    const functionDefaults = (
      name: string,
    ): Partial<nodejs.NodejsFunctionProps> => ({
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 512,
      vpc,
      vpcSubnets: isolated,
      securityGroups: [lambdaSg],
      projectRoot: REPO_ROOT,
      depsLockFilePath: join(REPO_ROOT, "package-lock.json"),
      logGroup: new logs.LogGroup(this, `${name}Logs`, {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });
    const bundling: nodejs.BundlingOptions = {
      format: nodejs.OutputFormat.ESM,
      target: "node24",
      mainFields: ["module", "main"],
      // pg などの CommonJS を ESM に同梱するため、require を用意する
      banner:
        "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
      // pg-native は使わない（pg が見つからなければ無視する任意の依存）。
      // @aws-sdk/rds-signer は Lambda のランタイムに含まれるとは限らないので、外さずに同梱する
      externalModules: ["pg-native"],
      sourceMap: true,
    };
    const environment = {
      NODE_ENV: "production",
      NODE_OPTIONS: "--enable-source-maps",
      // docs/infrastructure.md「DB接続」: Lambda からは接続プールサイズ 1 で直接接続する
      DB_POOL_MAX: "1",
    };

    const apiFn = new nodejs.NodejsFunction(this, "ApiFunction", {
      ...functionDefaults("ApiFunction"),
      description: "Tomayaken API (Hono)",
      entry: join(REPO_ROOT, "src", "lambda.ts"),
      handler: "handler",
      timeout: Duration.seconds(29),
      // DB への接続数の上限にもなる（TomayakenStackProps.apiConcurrency のコメント）
      reservedConcurrentExecutions: props.apiConcurrency,
      bundling,
      environment: {
        ...environment,
        // パスワードは渡さず、IAM 認証で入る（src/db/client.ts）
        DB_IAM_AUTH: "true",
        DB_HOST: db.dbInstanceEndpointAddress,
        DB_PORT: db.dbInstanceEndpointPort,
        DB_NAME,
        DB_USER: DB_APP_USER,
        // 管理者の JWT は API Gateway のオーソライザーが検証する（src/middleware/admin-auth.ts）
        ADMIN_AUTH_MODE: "apigw",
        CORS_ORIGIN: corsOrigins.join(","),
      },
    });
    db.grantConnect(apiFn, DB_APP_USER);

    // マイグレーションと seed を流す。API Gateway には公開せず、aws lambda invoke で呼ぶ
    const migrateFn = new nodejs.NodejsFunction(this, "MigrateFunction", {
      ...functionDefaults("MigrateFunction"),
      description: "Tomayaken DB migration and seed",
      entry: join(REPO_ROOT, "src", "migrate.ts"),
      handler: "handler",
      timeout: Duration.minutes(5),
      bundling: {
        ...bundling,
        // migrate() が読む SQL をバンドルの隣（db/migrations）に置く。src/migrate.ts と同じ相対位置
        commandHooks: {
          beforeBundling: () => [],
          beforeInstall: () => [],
          afterBundling: (inputDir: string, outputDir: string) => [
            `mkdir -p "${outputDir}/db"`,
            `cp -r "${inputDir}/src/db/migrations" "${outputDir}/db/migrations"`,
          ],
        },
      },
      environment: {
        ...environment,
        DATABASE_URL: databaseUrl,
        // マイグレーションのあと、API の Lambda が使うユーザーを用意する（src/migrate.ts）
        DB_APP_USER,
      },
    });

    // --- API Gateway（HTTP API）: すべてのパスを API の Lambda に渡す ---
    const apiIntegration = new HttpLambdaIntegration("ApiIntegration", apiFn);
    const httpApi = new apigwv2.HttpApi(this, "HttpApi", {
      description: "Tomayaken API",
      defaultIntegration: apiIntegration,
      // スロットリングを付けるため、既定のステージは自分で作る
      createDefaultStage: false,
      // CORS は API Gateway で返す。オーソライザーで止めたリクエストは Lambda（Hono）に
      // 届かないので、Hono の CORS では、ブラウザが 401 を読めず CORS のエラーになってしまう。
      // プリフライト（OPTIONS）も API Gateway が返すので、オーソライザーに止められない
      corsPreflight: {
        allowOrigins: corsOrigins,
        allowMethods: [apigwv2.CorsHttpMethod.ANY],
        allowHeaders: ["Authorization", "Content-Type"],
        maxAge: Duration.hours(1),
      },
    });

    // 管理者API: API Gateway の JWT オーソライザーで、Cognito のアクセストークンを検証する。
    // 署名・発行元・有効期限・クライアント（client_id）を見て、通ったものだけを Lambda に渡す。
    // Lambda は外に出られず、Cognito の公開鍵（JWKS）を取りに行けないので、検証はここで行う
    const adminAuthorizer = new HttpJwtAuthorizer(
      "AdminAuthorizer",
      `https://cognito-idp.${this.region}.amazonaws.com/${props.userPool.userPoolId}`,
      { jwtAudience: [props.userPoolClient.userPoolClientId] },
    );
    httpApi.addRoutes({
      path: "/api/v1/admin/{proxy+}",
      // OPTIONS は含めない（プリフライトは上の corsPreflight で API Gateway が返す）
      methods: [
        apigwv2.HttpMethod.GET,
        apigwv2.HttpMethod.POST,
        apigwv2.HttpMethod.PUT,
        apigwv2.HttpMethod.PATCH,
        apigwv2.HttpMethod.DELETE,
      ],
      integration: apiIntegration,
      authorizer: adminAuthorizer,
    });
    // 流量の上限。超えた分は Lambda に届く前に 429 で返す。
    // 発表で数十台の端末から使う程度を想定し、それより十分大きくしておく
    httpApi.addStage("DefaultStage", {
      stageName: "$default",
      autoDeploy: true,
      throttle: { rateLimit: 50, burstLimit: 100 },
    });

    // --- 出力 ---
    new CfnOutput(this, "ApiUrl", {
      value: `${httpApi.apiEndpoint}/api/v1`,
      description: "API のベース URL",
    });
    new CfnOutput(this, "MigrateFunctionName", {
      value: migrateFn.functionName,
      description:
        "マイグレーションと seed を流す Lambda（aws lambda invoke で呼ぶ）",
    });
    new CfnOutput(this, "AdminWebUrl", {
      value: adminWebUrl,
      description: "管理画面の URL",
    });
    new CfnOutput(this, "AdminWebBucketName", {
      value: adminWebBucket.bucketName,
      description: "管理画面のビルド結果を置く S3 バケット",
    });
    new CfnOutput(this, "AdminWebDistributionId", {
      value: distribution.distributionId,
      description:
        "キャッシュを消すときに使う CloudFront のディストリビューション ID",
    });
  }
}
