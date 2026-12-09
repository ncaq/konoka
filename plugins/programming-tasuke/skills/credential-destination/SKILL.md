---
name: credential-destination
description: Before sending tokens, passwords, API keys, or other credentials to a URL taken from an external response, such as a redirect target, an endpoint advertised by a configuration or discovery response, or a URL in a response body or header, verify that the destination is one the user configured or explicitly allowed. Treat such destinations as tamperable, compare the parsed scheme and host exactly instead of matching strings, and send nothing when the check fails. Use when writing code or configuration (HTTP clients that follow redirects, netrc, credential helpers) that sends credentials to a URL that did not come directly from the user's settings.
user-invocable: false
---

# 認証情報は検証した送り先にだけ送る

外部の応答が示すURLへ、トークンやパスワードやAPIキーなどの認証情報を送る前に、
その送り先が、利用者が設定した相手か、利用者が許可した相手かを検証してください。

応答は、サーバの侵害や通信の改ざんで書き換えられることがあります。
応答が示すURLをそのまま信じると、
攻撃者は自分のホストを送り先にするだけで、認証情報を受け取れてしまいます。
受け取られた認証情報は、本来の利用者になりすまして、
それを信頼する他のサービスにも使われかねません。

自分のコードが直接送る場合だけでなく、
netrcやクレデンシャルヘルパーやクライアントの設定に書いて、
他のプログラムに送らせる場合も同じです。

## 外部から来た送り先

利用者が設定した値ではなく、外部の応答から得た送り先は、
改ざんされうるものとして扱います。
例えば以下のものです。

- HTTPのリダイレクト先。
- 設定の取得先やディスカバリのエンドポイントが案内する、別のエンドポイント。
- レスポンスの本文やヘッダに含まれるURL。
  ページネーションの次のページへのリンクや、アップロード先のURLなどです。

応答が案内するURLにアクセスすること自体は構いません。
問題になるのは、そこへ自分の認証情報を付けることです。
認証が要るかを確かめる問い合わせや、署名付きURLへのアクセスのように、
認証情報を付けずに済むものは、付けずにアクセスします。

## 検証の方法

送り先は、利用者が設定した値か、そこから検証できる範囲に限ります。

- URLを文字列のまま前方一致や部分一致で比べず、
  パースしてからスキームとホストを完全一致で比べます。
  `https://example.com`との前方一致は、
  `https://example.com.attacker.test`にも`https://example.com@attacker.test`にも一致します。
  ホストの`example.com`との後方一致は、`attacker-example.com`にも一致します。
- スキームはHTTPSに限ります。
  HTTPでは、経路の途中で認証情報を読まれます。
- 設定した相手とは別のホストへ送る必要がある構成では、
  応答を信じて送り先を広げずに、
  送ってよいホストを利用者が設定で明示できるようにします。
- OpenID Connectのディスカバリのように、
  案内を受け取る手順と、その応答で確かめるべき値をプロトコルが定めている場合は、
  その手順に従って検証します。
- 検証に通らなければ、認証情報を送らずに止めます。
  認証情報なしで続けるか処理を失敗させるかは元の処理の性質で決めますが、
  どちらでも送らなかった理由を警告やエラーに残します。

## リダイレクト

HTTPクライアントが自動でリダイレクトを辿ると、
検証したURLとは別のホストへ認証情報が送られることがあります。
リダイレクトの時に認証情報を外すかどうかは、
クライアントや認証情報の渡し方によって違います。

- `curl --location-trusted`のように、
  リダイレクト先の別のホストにも認証情報を送らせる指定は使いません。
- 認証情報を付けたリクエストでリダイレクトを辿る必要がある時は、
  使うクライアントがホストの変わるリダイレクトで認証情報を外すことを確かめるか、
  自動のリダイレクトを止めて、リダイレクト先を検証してから送り直します。

## 例

GitHub Actionsのアクションが、
利用者が入力の`server-url`で指定したキャッシュサーバに設定を問い合わせて、
応答が案内するsubstituterのホストへOIDCトークンを送らせるnetrcを書く場合です。

応答のsubstituterをそのまま使うと、
サーバの侵害や応答の改ざんで、トークンを別のホストへ送らされかねません。
netrcを書く前に、substituterがHTTPSで`server-url`と同じホストであることを確かめます。

```typescript
/**
 * cache-configが案内するsubstituterへOIDCトークンを送ってはいけない理由を返します。
 * 送ってよければ`undefined`です。
 */
function untrustedSubstituterReason(server: URL, substituter: URL): string | undefined {
  if (substituter.protocol !== "https:") {
    return `the substituter ${substituter.href} does not use HTTPS`;
  }
  if (substituter.hostname !== server.hostname) {
    return (
      `the substituter host ${substituter.hostname} ` +
      `differs from the server host ${server.hostname}`
    );
  }
  return undefined;
}
```

理由が返った時は、警告を出してnetrcを書かずに終わります。
キャッシュを読めなくても、ジョブの本来の目的は続けられるためです。
