---
name: try-before-drop
description: Do not preemptively drop or disable a feature only because secondhand information such as issue reports, forum posts, or old known bugs says it will not work. When the feature can be enabled in the actual environment, the risk is small, and the change is easy to revert, keep it in the plan, try it, and leave the concern as a note. Use when planning or configuring features and research suggests that something may not work.
user-invocable: false
---

# 伝聞だけを理由に機能を外さない

調べた情報だけを根拠に「動かないはず」と判断して、
機能を予防的に外した計画や設定を出さないでください。

issueやフォーラムへの報告、ブログの記事、既知のバグの一覧のような二次情報は、
報告した人の環境とその時点のバージョンでの結果です。
手元の環境では既に直っていたり、そもそも条件が違っていたりすることがあります。
最初から外してしまうと、動くかどうかを確かめる機会そのものが失われます。
伝聞よりも、実際の環境で確かめた結果を重視します。

## 外さずに試す機能

以下を全て満たす機能は、二次情報の「動かない」という報告だけを理由に外しません。

- 実際に使う環境で有効にして試せる。
- 動かなかった場合の被害が小さい。
- 動かなければ、外すだけで元に戻せる。

まずその機能を有効にした計画を出してください。
調べて見つかった懸念は、情報源へのリンクを添えて注記に留めます。
試して動かなければ、その時に外せば済みます。

自分で試せるなら試して、その結果で判断します。
ログインして画面を確かめるような、ユーザにしか試せない確認が必要なら、
何を試せば確かめられるのかを計画に書きます。

例えば、ログインマネージャが特定のセッションを起動できないという報告を見つけても、
セッションの選択肢を1つ足すだけなら、足した上で実際にログインを試してもらいます。

## 試す前に外してよい場合

以下のような場合は、試す前に外すか、外すかどうかをユーザに相談して構いません。

- 有効にすると、データの消失や起動不能のような元に戻しにくい被害が出るおそれがある。
- 使っているバージョンの公式のドキュメントに、対応していないと明記されている。
- 試せる環境が手元に無く、試すのに大きな費用や時間がかかる。

外す場合は、外した理由と根拠にした情報を書き残してください。
後で状況が変わった時に、外したままでよいのかを判断できるようにするためです。
