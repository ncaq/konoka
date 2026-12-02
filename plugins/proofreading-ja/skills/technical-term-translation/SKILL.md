---
name: technical-term-translation
description: Do not render English technical terms as unnatural literal Japanese translations, such as 消毒 for sanitize or 閉包 for a Nix closure. Use the term established in that field, keep the English or the code name, or describe concretely what the process does. Use when writing or proofreading Japanese text that mentions English technical terms, including comments, documentation, commit messages, pull requests, and review replies.
user-invocable: false
---

# 英語の技術用語を不自然な直訳にしない

英語の技術用語を日本語の文章に書く時は、
辞書の訳語をそのまま当てた不自然な直訳にしないでください。

例えばsanitizeを「消毒」、
Nixのstore pathのclosureを「閉包」と書くと、
読み手は何を指しているのかをすぐには掴めません。
どちらも辞書や他の分野では通じる訳語ですが、
その文脈では使われていないためです。
closureは数学では閉包と訳されますが、
プログラミングの文脈ではクロージャと書くのが普通です。
同じ英語でも、分野によって定着している語が違います。

## 書き方の選び方

以下から、その文脈の読み手に最も通じるものを選びます。

- その分野で定着しているカタカナ語があれば、それを使います。
  例えばclosureはクロージャ、hookはフックと書きます。
- その分野で定着している漢字の訳語があれば、それを使います。
  例えばdependencyは依存関係、deprecatedは非推奨、lazy evaluationは遅延評価と書きます。
- その分野で英語のまま使われている語は、英語のまま書きます。
  例えばstore pathです。
- 関数やコマンドのようにコードに名前があるなら、
  `sanitizeDetail`のようにバッククォートで名前をそのまま書きます。
  訳語を当てるより正確で、読み手がコードを探せます。
- 定着した訳語が無い語や、意味の広い語は、
  その処理が具体的に何をするのかを書きます。
  例えばsanitizeは、「制御文字を除く」のように何を除くのかを書きます。

定着しているかどうかは、
その分野の公式ドキュメントの日本語訳や、
その分野の人が書く日本語の文章で使われているかで判断します。
訳語を思い付いても、その分野の文章で見かけた覚えが無いなら、
直訳を疑って上の別の書き方を選びます。

## 他の人の文章の語を引き継がない

レビューコメントやissueのような他の人の文章が直訳の語を使っていても、
返信やコミットメッセージのような自分の文章では、その語を引き継ぎません。
上の書き方の選び方で選んだ語を使います。

相手の文章を引用する時は、引用の中の語は書き換えません。

## 既存の文章

この規則は、新しく書く文章に当てはめます。
既存の文章にある直訳の語を、この規則のためだけに一斉に書き換えることはしません。
ユーザが指示した場合や、校正で読みにくさを直す場合に書き換えます。
