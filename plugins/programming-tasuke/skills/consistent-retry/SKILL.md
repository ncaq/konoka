---
name: consistent-retry
description: Within one process, handle external calls of the same kind consistently. Retry transient failures through a shared helper rather than at only one call site, and decide by the purpose of the process, not per call, whether a call that still fails aborts everything or warns and continues. Use when writing or reviewing code that makes HTTP requests, API calls, or other external calls that can fail transiently, or when adding retry or failure handling to one of them.
user-invocable: false
---

# 同じ種類の外部呼び出しの再試行と失敗の扱いをそろえる

同じ処理の中で、HTTPリクエストや外部のAPIやコマンドの呼び出しのような、
同じ種類の外部呼び出しを複数するときは、
一時的な失敗の再試行と、それでも失敗した時の扱いをそろえてください。

一つの呼び出しだけ再試行が無かったり、失敗した時に処理全体を止めたりすると、
その呼び出しが処理全体の弱点になります。
他の呼び出しを再試行して失敗にも耐えるように書いていても、
残った一つの呼び出しが一時的に失敗しただけで、処理全体が失敗してしまいます。

例えばGitHub Actionsのあるアクションは、
キャッシュサーバの設定の取得は再試行して、失敗しても警告して続けていました。
しかし同じアクションの中の認証トークンの取得は再試行せず、失敗するとジョブ全体を落としていました。
キャッシュが無くてもジョブは続けられるのに、
トークンの発行元が一時的に5xxを返したりタイムアウトしたりしただけで、
このアクションを使う全てのジョブが失敗しえました。

## 再試行は共通の関数にする

再試行を個々の呼び出しの中に書くと、後から足した呼び出しで漏れます。
再試行は回数や待ち時間ごと共通の関数に切り出して、
同じ種類の外部呼び出しはその関数を通してください。
外部呼び出しを足すときや、既存の呼び出しに再試行を足すときは、
同じ処理の中の他の呼び出しも共通の関数を使うべきかを検討します。

使っているライブラリに再試行の仕組みがあるなら、それを共通の設定で使っても構いません。

例えばTypeScriptでは以下のように書きます。

```typescript
import { setTimeout } from "node:timers/promises";

/** `f`を実行して、一時的な失敗なら待つ時間を倍にしながら最大`retries`回再試行します。 */
async function retry<T>(f: () => Promise<T>, retries = 3, delayMs = 1000): Promise<T> {
  try {
    return await f();
  } catch (err) {
    if (retries <= 0 || !isTransient(err)) {
      throw err;
    }
    await setTimeout(delayMs);
    return retry(f, retries - 1, delayMs * 2);
  }
}

// 同じ種類の呼び出しは、どれも同じ関数で再試行します。
const config = await retry(() => fetchCacheConfig(serverUrl));
const token = await retry(() => fetchToken(request));
```

### 一時的な失敗だけを再試行する

再試行するのは、タイムアウトや接続の失敗やサーバのエラーのような、
時間を置けば通るかもしれない失敗だけです。
HTTPの4xxのように、何度送っても結果が変わらない失敗は再試行しません。
ただし429のように、待てば通ることを示すものは再試行します。
この判定も共通の関数に含めると、呼び出しごとに判定がずれません。

応答を受け取った後の解析や検証の失敗は、再試行しても結果が変わらないので、再試行の外で行います。

## 失敗した時の扱いをそろえる

再試行しても失敗した時に、処理全体を止めるのか、警告を出して続けるのかも、
呼び出しごとにばらばらに決めずに、処理の目的に照らしてそろえてください。

キャッシュのように、無くても本来の処理を続けられるものを用意する処理なら、
どの呼び出しが失敗しても警告して続けます。
一つの呼び出しの失敗だけで処理全体を止める理由はありません。
逆に、結果が無いと先に進めない処理なら、どの呼び出しが失敗しても止めます。

失敗を警告に変える`try`などの外に、一つの呼び出しだけが漏れていないかも確かめてください。
警告して続けるときは、どの呼び出しが何の理由で失敗したのかを警告に含めます。
`programming-tasuke:use-error-info`スキルを参照してください。

同じ処理の中でも、続けると既存の認証情報を失うような、止める必要のある失敗もあります。
そのような呼び出しには、他と扱いを変える理由をコメントで書き残してください。

## 外側で呼び出し直す場合

定期的に取り直す処理のように、失敗しても外側で後から呼び出し直す仕組みがある場合は、
内側で再試行を重ねなくて構いません。
二重に再試行すると、試行の回数や待ち時間が掛け算で増えるためです。
その場合は、なぜここでは再試行しないのかをコメントで書き残してください。
