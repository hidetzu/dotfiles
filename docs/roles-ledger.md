# 台帳の入口用ユーザー（roles-ledger）

役のセッションが、キューと台帳（`queue.db`）や停止を、`inbox` を通らずに書き換えられないようにする。
案件ごとの AI 用ユーザー（次の段）の前に、台帳の側を先に分ける。Arch だけ（オーナーの決め、2026-12-19）。

## 何が変わるか

| | 今 | 入れたあと |
|---|---|---|
| `queue.db` と `config.json` | `~/.claude/roles/`。セッションと同じユーザーが直接書ける | `/var/lib/roles-ledger/`（`roles-ledger` の持ち物、700）。直接は開けない |
| `inbox.mjs` | `~/dotfiles` へのリンク。セッションが書き換えられる | `/usr/local/lib/roles-ledger/` に写したもの（root の持ち物）。入れ替えは `setup-arch.sh --apply`（sudo） |
| セッションからの呼び方 | `node inbox.mjs …` | `roles-inbox …`（`sudo -n -u roles-ledger inbox-user`。パスワードなし） |
| `resume`、`register` | 端末で名前を打ち返す（壁ではない） | `roles-admin …`（`inbox-admin`。sudo のパスワードを毎回要る） |
| 案件のリポジトリの一覧 | `inbox` が作業フォルダの AGENTS.md を毎回読む | `roles-admin register <作業フォルダ>` のときに写す。AGENTS.md を変えたら登録し直す |

## 壁になるもの、ならないもの

- **壁**：`queue.db` を開けるのは `roles-ledger` だけ。セッションが `roles-ledger` として動かせるのは `inbox-user` だけで、`inbox-user` は `resume` と `register` を断る（`INBOX_MODE=user`）。呼び出し側の環境変数は `INBOX_WHO` 以外は渡らない（試験用の継ぎ目も、`INBOX_HOME` も）。
- **壁**：`resume` と `register` は、sudo のパスワードを毎回要る（`timestamp_timeout=0`）。セッションはパスワードを知らない。
- **壁ではない**：オーナーの sudo が `NOPASSWD: ALL` なら、パスワードの壁はない（`setup-arch.sh` が警告する）。
- **壁ではない（次の段で直す）**：この段では、セッションはまだオーナーと同じユーザーで動く。`--target` と作業フォルダからの案件の決め方は、呼んだ側の申告のまま。案件 A のセッションが案件 B の行を読める。
- **壁ではない**：`git`、`gh` は止めない（実行係で止める。まだない）。

## 入れ方（オーナーが端末で）

1. `sudo pacman -S nodejs`（`/usr/bin/node`。mise の node はホームの中なので、`roles-ledger` から動かせない）
2. `sudo bash ~/dotfiles/devhost/roles/ledger/setup-arch.sh`：何をするかを出す（何も変えない）
3. 読んでよければ `--apply` を付けて流す
4. `roles-admin register <作業フォルダ>` を案件ごとに

今のキュー（`~/.claude/roles/queue/`）の移し方と、`start-role` と `slack-watch` を `roles-inbox` に切り替えることは、別の PR。

## 確かめ

`setup-test.sh` が、使い捨ての Arch コンテナで `setup-arch.sh --apply` を本当に流し、普通のアカウントから確かめる（CI の `roles-ledger`）。実機では流さない（ユーザーを作り、`/etc/sudoers.d` を書くため。コンテナの外では断る）。
