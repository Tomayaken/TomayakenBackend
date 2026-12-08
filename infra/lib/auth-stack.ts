import {
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  type StackProps,
} from "aws-cdk-lib";
import * as cognito from "aws-cdk-lib/aws-cognito";
import type { Construct } from "constructs";

/**
 * 運営者（管理者APIを使う人）のログインに使う Cognito のユーザープール
 * （docs/infrastructure.md「管理者の認証（Cognito）」）。
 *
 * 本番のスタック（TomayakenBackend）は使い終わるたびに消すので、運営者のアカウントが
 * 消えないよう、別のスタックにして置いておく。staging（Workers）も同じユーザープールで検証する。
 * Cognito は使った人数に応じた課金で、置いておくだけでは料金はかからない。
 */
export class TomayakenAuthStack extends Stack {
  readonly userPool: cognito.UserPool;
  readonly userPoolClient: cognito.UserPoolClient;

  constructor(scope: Construct, id: string, props: StackProps = {}) {
    super(scope, id, props);

    // 運営者のアカウントは管理者が作る（aws cognito-idp admin-create-user）。自分では登録できない
    this.userPool = new cognito.UserPool(this, "OperatorPool", {
      userPoolName: "tomayaken-operators",
      selfSignUpEnabled: false,
      signInAliases: { username: true },
      signInCaseSensitive: false,
      passwordPolicy: {
        minLength: 12,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: false,
      },
      // メールを送る設定をしていないので、パスワードを忘れたら管理者が設定し直す
      accountRecovery: cognito.AccountRecovery.NONE,
      // 要らなくなったら cdk destroy TomayakenAuth で、運営者のアカウントごと消す
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // 管理画面（ブラウザ）から使うクライアント。ブラウザには秘密を置けないので、
    // クライアントシークレットは作らない
    this.userPoolClient = this.userPool.addClient("AdminWebClient", {
      userPoolClientName: "admin-web",
      generateSecret: false,
      authFlows: { userPassword: true, userSrp: true },
      accessTokenValidity: Duration.hours(1),
      idTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.days(7),
      // ユーザー名が存在するかどうかを、エラーの違いから分からないようにする
      preventUserExistenceErrors: true,
    });

    const issuer = `https://cognito-idp.${this.region}.amazonaws.com/${this.userPool.userPoolId}`;
    new CfnOutput(this, "UserPoolId", {
      value: this.userPool.userPoolId,
      description: "運営者のユーザープール",
    });
    new CfnOutput(this, "UserPoolClientId", {
      value: this.userPoolClient.userPoolClientId,
      description: "管理画面のクライアント（ADMIN_JWT_CLIENT_ID）",
    });
    new CfnOutput(this, "Issuer", {
      value: issuer,
      description: "JWT の発行元（ADMIN_JWT_ISSUER）",
    });
    new CfnOutput(this, "JwksUrl", {
      value: `${issuer}/.well-known/jwks.json`,
      description: "JWT の公開鍵（ADMIN_JWKS_URL）。staging で使う",
    });
  }
}
