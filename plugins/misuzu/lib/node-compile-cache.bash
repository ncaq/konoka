# shellcheck shell=bash

# Node.jsのコンパイルキャッシュを有効にします。
# `bin/`のラッパーが`source`で読み込みます。
#
# V8がバンドルをコンパイルした結果をディスクに保存して、2回目以降の起動でコンパイルを省きます。
# キャッシュが無い初回だけは、キャッシュを書き出す分だけ起動が少し遅くなります。
#
# 置き場は`/tmp`の下のユーザごとのディレクトリです。
# ログアウトを跨いで残る一方で、
# 使われなくなった古いキャッシュはsystemd-tmpfilesのような掃除の仕組みが消してくれます。
konoka_enable_node_compile_cache() {
  # CIでは有効にしません。
  # 使い捨ての環境ではキャッシュが次の実行まで残らず、得られる効果が小さいためです。
  # `CI`はGitHub Actionsをはじめ多くのCIが設定する環境変数です。
  if [ -n "${CI:-}" ]; then
    return
  fi

  # 利用者が自分でキャッシュの置き場を決めている場合は、その指定に従います。
  if [ -n "${NODE_COMPILE_CACHE:-}" ]; then
    return
  fi

  local cache_root="/tmp/konoka-${UID}"

  # 既にあれば`mkdir`の起動を省きます。
  # 作れなかった場合はキャッシュを諦めるだけで、プログラム本体はそのまま起動させます。
  if [ ! -d "${cache_root}" ]; then
    mkdir -m 700 "${cache_root}" 2>/dev/null || return 0
  fi

  # `/tmp`は他のユーザと共有するので、
  # 同じ名前のディレクトリやシンボリックリンクを先回りで作られると、
  # 細工されたキャッシュを読み込まされて任意のコードを実行される恐れがあります。
  # そのため自分の所有する実ディレクトリである場合だけ使います。
  # 自分で作ったディレクトリは他のユーザから書き込めない権限で、
  # `/tmp`のスティッキービットにより他のユーザが差し替えることもできません。
  if [ ! -O "${cache_root}" ] || [ -L "${cache_root}" ]; then
    return
  fi

  export NODE_COMPILE_CACHE="${cache_root}/node-compile-cache"
}

konoka_enable_node_compile_cache
