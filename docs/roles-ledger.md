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
- **壁ではない（オーナーの決めを待つ）**：オーナー専用は `resume` と `register` だけ。`say`、`answer`、`route`、`next --target owner`、オーナーのキューの `done` は、`inbox-user` から誰でも打てる。roles.md は「pm が PR の番号と head の sha を書いて上げた行への `inbox answer`」をマージの許可に数えるので、セッションがその行を取って `answer` すれば、パスワードなしで許可を偽れる。
- **壁ではない**：入れるコードは `~/dotfiles` から写す。`~/dotfiles` はセッションが書ける。`setup-arch.sh` は、未コミットの変更があれば `--apply` を断り、写すファイルの commit と sha256 を出すが、書き換えてコミットされたものは止めない。**`--apply` の前に、前回入れたときからの `devhost/roles/` の差分を、オーナーが読む**（入れた commit は `/usr/local/lib/roles-ledger/INSTALLED` に残り、次の dry run が `git diff` の打ち方を出す）。`setup-arch.sh` 自身も同じ場所にあり、未コミットの拒み、commit と sha256 の表示も、事故を防ぐもので壁ではない。書き換えられた `setup-arch.sh` は、それを出さず、偽れる（git の `status` も、`assume-unchanged` などで静かにできる）。表示は `setup-arch.sh` が正直なときだけ正しい。表示した sha256 と入れるものは同じ（root の一時フォルダに一度写してから入れる）。
- **壁ではない**：オーナーがパスワードを打つ相手（`roles-admin`、`PATH` の先の `sudo`、シェルの設定）は、セッションが書き換えられる。偽のプロンプトでパスワードを聞き出せる。**オーナーは、自分の端末で、`type sudo roles-admin` と、シェルの設定が自分のものかを確かめてから打つ**。`roles-admin register` が出す JSON（セッションが書ける AGENTS.md から作る）も、読んでから打つ。
- **壁ではない**：パスワードなしで root と同じになれるもの（`docker`、`disk` などのグループ、`!authenticate`、ほかの `NOPASSWD` の規則）をオーナーが持てば、同じユーザーで動くセッションが、データもコードも sudoers も書ける。`setup-arch.sh` は、入れる前と入れたあとに、これを警告する。`/etc/sudoers.d/` でこのファイルより後ろに読まれる規則は、ここの規則を上書きできる。
- **壁ではない**：`INBOX_WHO` は名乗りで、本人の確かめではない。

## 入れ方（オーナーが端末で）

前提：roles.md の直し（`inbox answer` をマージの許可から外す。オーナーの決め、2026-12-19）が入っていること。入る前に台帳を入れると、上の穴が開いたまま動く。

1. `sudo pacman -S nodejs`（`/usr/bin/node`。mise の node はホームの中なので、`roles-ledger` から動かせない）
2. `sudo bash ~/dotfiles/devhost/roles/ledger/setup-arch.sh`：何をするかと、写すファイルの commit と sha256、警告を出す（何も変えない）
3. 前回からの `devhost/roles/` の差分を読み、よければ `--apply` を付けて流す。`/etc/sudoers.d/roles-ledger` が違っていれば断るので、差分を読んで `--force` を足す
4. `roles-admin register <作業フォルダ>` を案件ごとに

今のキュー（`~/.claude/roles/queue/`）の移し方と、`start-role` と `slack-watch` を `roles-inbox` に切り替えることは、別の PR。

## 確かめ

`setup-test.sh` が、使い捨ての Arch コンテナで `setup-arch.sh --apply` を本当に流し、普通のアカウントから確かめる（CI の `roles-ledger`）。実機では流さない（ユーザーを作り、`/etc/sudoers.d` を書くため。コンテナの外では断る）。
