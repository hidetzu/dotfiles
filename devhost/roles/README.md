# 役ごとのセッション起動と、依頼のキュー

複数の AI セッションに役を持たせて動かす仕組み。ここに置いたファイルは、`make deploy ROLE=devhost` で `~/.claude/roles/` に symlink される。
役の中身（`roles.md`）を直すときは、このリポジトリのファイルを直す。

```sh
node devhost/roles/selftest.mjs          # 役の起動と clone。node と git だけで確かめる
node devhost/roles/inbox-selftest.mjs    # キュー。node（node:sqlite が使える版）だけで確かめる
node devhost/roles/slack-watch-selftest.mjs   # Slack の watcher。手元の代わりのサーバーで確かめる
node devhost/roles/team-board-selftest.mjs    # チームの画面。代わりの claude と一時のキューで確かめる
make deploy ROLE=devhost
```

## 全体像

```text
Slack ─▶ watcher ─ add ─┐
                        ├▶ inbox ─▶ プロジェクトの PM ─▶ dispatcher ─▶ worker ─▶ reviewer
スマホ ─▶ intake ─ say ─┘   │             ▲
                            └ 当たらない ▶ owner のキュー ─ intake が route ─┘
スマホから PM に直接（任意）──────────────▶ PM（キューを通らない）
```

- **watcher**：自分の監視対象を見て、依頼をキューに積む。振り分けも本文の判断もしない。
- **inbox**：キューを開く唯一の窓口。積むときに、リンクをプロジェクトの設定と照らして機械的に振り分ける。AI は使わない。
- **PM**：プロジェクトごとのセッション。キューから取り、タスクにして dispatcher に渡す。決められなければオーナーに上げる。
- **オーナー**：どのプロジェクトにも当たらなかった依頼を見て、自分で渡す。取り消せない決めをする。

設計の全体（仕様、受け入れ条件、まだ決まっていないこと）は [`docs/roles-queue.md`](../../docs/roles-queue.md)。

### 今できていること

| 部品 | 状態 |
|---|---|
| `start-role.mjs`、`checkout.mjs`、`repos.mjs` | 使える（`pm`、`dispatcher`、`reviewer`） |
| `inbox.mjs`（キュー） | 使える。自己テストあり |
| 役ごとの設定（`--settings` と雛形） | 使える。雛形の `allow` は、pm と intake の台帳の入口だけ |
| `intake`（オーナーとの窓口。スマホはここにつなぐ） | 起動と `roles.md` の手順を書いた。実際のセッションと `--model sonnet`、`--remote-control` は未確認 |
| `slack-watch.mjs` | 使える。自己テストは手元の代わりの Slack で行い、本物の Slack では未確認 |
| GitHub の依頼 | watcher は作らない。オーナーが issue や PR の URL を添えて intake に伝える（`docs/roles-queue.md` の「GitHub の依頼」）。`inbox add` に JSON を渡して手で積むこともできる |
| PM が `inbox` を使う決め（`roles.md` の「依頼のキュー」） | 書いた。実際の PM のセッションでは未確認 |
| devhost の `init` での Node の導入 | まだない。`node:sqlite` が使える版を別に入れる（動作を確かめたのは、手元の v26.15.0 と、CI の Node 24（`node-version: 24`）） |

## 作業ディレクトリ

案件ごとにフォルダを作り、AGENTS.md に対象のリポジトリと案件の決まりを書く。Codex はこれをそのまま読む。
Claude Code にも同じ内容を読ませるため、次の 1 行だけの CLAUDE.md を並べて置く。

```markdown
@AGENTS.md
```

AGENTS.md の例：

```markdown
## リポジトリ

- api: https://git-codecommit.ap-northeast-1.amazonaws.com/v1/repos/api
- https://github.com/example/web.git

## 振り分け

- https://sheets.example.com/d/api-plan
```

- `名前:` を省くと、URL の最後の部分が名前になる。URL にパスワードやトークンは書かない。
- `## 振り分け` は、リンクがこの URL で始まる依頼をこのプロジェクトに渡す、という印。リポジトリの URL と、その PR や issue のリンクは、書かなくても当たる。

## 起動

作業ディレクトリで、役ごとに端末を開いて実行する。

```sh
node ~/.claude/roles/start-role.mjs pm
node ~/.claude/roles/start-role.mjs dispatcher
node ~/.claude/roles/start-role.mjs reviewer          # Codex なら reviewer codex
```

オーナーとの窓口（intake）は、どのプロジェクトにも属さないので、作業ディレクトリでなくてよい。スマホ（Remote Control）はここにつなぐ。

```sh
node ~/.claude/roles/start-role.mjs intake --remote   # 軽いモデル（既定は sonnet）で、Remote Control つきで起動
node ~/.claude/roles/start-role.mjs intake --model opus
```

- `--dry-run`：何も作らず、起動する形だけを出す。
- `--remote`：Claude Code を Remote Control つき（セッション名と同じ名前）で起動する。実機では未確認。
- `--model NAME`：intake のモデル。省くと `sonnet`。エイリアスが通るかは実機では未確認。
- `--project NAME`：セッション名の頭を決める。フォルダ名が同じ案件があるときに使う。一度指定すれば `.roles/project` に残る。
- コードは役とワーカーごとに `.roles/<名前>/<リポジトリ>` に clone する。自動では消さない。

### まとめて起動する（WezTerm）

WezTerm の中なら、作業ディレクトリで次を流すと、1 つのタブを、左に pm、右上に dispatcher、右下に reviewer の 3 つに分けて、それぞれで `start-role.mjs` を流す（オーナーの決め、2026-12-19）。タブにはプロジェクトの名前を付ける。intake は、`intake` という名前の別のタブで開く。

```sh
node ~/.claude/roles/start-roles.mjs                     # pm、dispatcher、reviewer を 1 つのタブに
node ~/.claude/roles/start-roles.mjs --intake --remote   # intake も開き、どれも Remote Control つき
```

- 先に、どの役も `start-role.mjs --dry-run` で確かめる。確かめは、タブと同じ環境で流す。1 つでも断られたら、タブを 1 つも開かない。
- 同じ役のセッションが 2 つあると、両方がキューを取る。そこで、次のどちらかなら、その役は起動しない。
  - タブか pane に、その名前が出ている（claude は pane の題を「印 セッション名」にする。実機の `wezterm cli list` で「✳ my-os-pm」の形を見た。題の形が違えば、次の ps だけで見分ける）。
  - 同じ名前の `claude`（`-n <名前>`）が動いている（`ps` で見る）。
  - 見えないのは、別の名前で動いているセッション（たとえば codex）だけ。
- タブは `env -i` で、決めた変数だけを、この端末から渡して起動する。
  - 渡す変数：`PATH`、`HOME`、`USER`、`LOGNAME`、`SHELL`、`LANG`、`LC_ALL`、`TERM`、`COLORTERM`、`XDG_RUNTIME_DIR`、`XDG_CONFIG_HOME`、`SSH_AUTH_SOCK`、`CLAUDE_CONFIG_DIR`（`start-roles.mjs` の `KEEP`）。
  - そのほか（`SLACK_USER_TOKEN` など）は、この端末のものも mux のものも渡らない。`slack-watch` は開かない（今までどおり起動する）。
  - 足りない変数があれば、実機で見つかる。そのときは `KEEP` に足す。
- WezTerm の外では、何も開かず、役ごとに流すコマンドを出す。
- 動いている役はそのままにし、起動する役だけを、新しいタブに同じ並びで開く（そのことを出力に出す）。
- セッションが終わると、その pane が閉じ、残りの pane が広がる。開いて 2 秒のうちに閉じた pane は、失敗として出す（`claude` が見つからない、ログインしていない、など）。理由は、その役を手で `start-role.mjs` で流すと見える。
- `--project`、`--remote`、`--dry-run` は `start-role.mjs` と同じ。Codex の役はまとめて起動できない（`start-role.mjs reviewer codex` を流す）。

## チームの詰まりを見る（`team-board.mjs`）

オーナーが自分の端末で開く、読み取り専用の全画面表示。全案件の詰まりと、オーナーの答えを待っているものを出す。

```sh
node ~/.claude/roles/team-board.mjs                # 全案件
node ~/.claude/roles/team-board.mjs my-project     # 1 案件から開く
node ~/.claude/roles/team-board.mjs --once         # 1 回だけ出力
```

- 見るのは、台帳（`inbox status --json`）、`claude agents --json --all`、dispatcher のサブエージェントの記録の 3 つ。台帳が読めなければ表示を更新せず、ほかの 2 つが読めなければ「不明」と出す。
- 詰まりは、案件の停止、役の不在、端末での返答待ち、オーナーの答え待ち、30 分以上たまった仕事の順に見る（`team-state.mjs`）。
- intake はどの案件にも属さないので、全体の画面に別の行で出す。intake の端末が許可や答えを待っていれば「あなたの答えを待っているもの」にも出す。
- 持ち手は、タスクの状態名（なければ担当）から決める。状態名は自由入力なので、`team-state.mjs` の `HOLDER` にない名前は「不明」と出す。
- 「動きなし」は台帳の最後の更新からの時間。台帳に書かれない作業は見えない。端末での返答待ちは、始まった時刻が取れないので、画面を開いてからの時間を出す。
- ワーカーの記録は Claude Code の内部の形で、公式の文書にはない（2.1.355 で確かめた）。版が変わると読めなくなりうる。本文は読まず、名前、最後に使った道具の名前、更新時刻だけを使う。6 時間動きのないものは数えない。
- 台帳を使っているときは、`inbox status` のある版を `setup-arch.sh` で入れ直してから使う（`docs/roles-ledger.md`）。

## 役ごとの設定（許可と禁止）

役のセッションに前もって許可すること、禁じることは、Claude Code の設定ファイルで持つ。オーナーが書き、`start-role.mjs` が `--settings` で渡す。セッションの文章（roles.md や AGENTS.md）では持たない。

| 役 | 置き場所 |
|---|---|
| pm、dispatcher、reviewer | `~/.claude/roles/projects/<プロジェクト>/<役>.settings.json` |
| intake | `~/.claude/roles/intake.settings.json` |

`<プロジェクト>` はセッション名の頭（`--project` か、作業ディレクトリの名前）と同じ。雛形は `make deploy` で `~/.claude/roles/settings/` に張られるので、コピーして使う。リンクのまま置かない（雛形を変えたとき、黙って許可が変わるため）。

```sh
mkdir -p ~/.claude/roles/projects/my-project
for role in pm dispatcher reviewer; do
  cp ~/.claude/roles/settings/$role.settings.json ~/.claude/roles/projects/my-project/
done
cp ~/.claude/roles/settings/intake.settings.json ~/.claude/roles/
```

- pm と intake の雛形の `allow` は、台帳の入口 `Bash(/usr/local/lib/roles-ledger/roles-inbox:*)` だけ。dispatcher と reviewer の `allow` は空（キューを使うのは、頼まれたときの `inbox stop` だけなので、毎回聞く。オーナーの決め、2026-12-19）。Claude Code の設定は `Bash(sudo:*)` を拒むので、役は `sudo` を打てない。そのため、台帳の入口は、`setup-arch.sh` が入れる root の持ち物のコマンドにし、そのパスだけを許す（root の持ち物なので、セッションは中身を変えられない。オーナーの決め、2026-12-19）。ほかの操作は、このままではすべて毎回聞く。`start-role` は、台帳を使う pm と intake の設定に入口の `allow` がなければ、起動のときに知らせる。聞かずに進めてよい操作は、オーナーが `allow` に足す（roles.md の「マージと push」）。足してよいのは作業ブランチの push と draft の PR の作成まで。マージ（`gh pr merge`）と `gh pr ready` は、案件ごとにマージを許すときだけ、その案件の pm の設定に書く（roles.md の「案件ごとのマージの許可」。オーナーの決め、2026-12-19）。雛形には書かない。自動マージのあるリポジトリでは、draft でない PR の枝への push も書かない。draft の PR の作成は `Bash(gh pr create --draft *)` と書く（`--draft` が先頭の形だけに当たり、ほかの形は聞くほうに倒れる）。`--draft` のない `Bash(gh pr create *)` や `--draft=false` は、draft でない PR の作成も通すので書かない。この書き方の当たり方は測っていない。roles.md の「必ず止まる」に当たる操作は、`allow` に書いても聞く。force push やデフォルトブランチへの直接の push などは、聞いても使わない。
- 全役に共通の `deny`（4 つの雛形で同じ。selftest が pm のものと突き合わせる）：
  - force push（フラグが前でも後ろでも、`+` つきの refspec も）と、`--mirror`・`--prune`（リモートのブランチを消しうる）
  - `git -C`、`--git-dir`、`--work-tree`、`-c` を挟んだ push（この形はほかの規則に当たらないため、まとめて止める。push は clone の中で `git push …` と書く）
  - `main` と `master` への push（`-u` つき、`feat:main` の形も）
  - リモートのブランチの削除（`--delete`、`-d` の形。`:ブランチ` の形は止められない。下を参照）
  - `gh pr merge --admin`、自動マージの予約（`gh pr merge --auto`）、`gh api` でのマージと `DELETE`、`gh repo delete`
  - 決まりのファイルの書き換え：`~/dotfiles`、`~/.claude/roles` のスクリプトと設定、`~/.claude` の `settings.json`・`settings.local.json`・`CLAUDE.md`・`skills`・`commands`・`agents`・`hooks`
- 役ごとに足す `deny`：dispatcher はマージ。reviewer は push、commit、マージ。intake は push、commit、マージと、どこのファイルの書き換えも（`Edit(//**)`）。
- パスの規則は `Edit(…)` だけで書く。Claude Code は `Write(パス)` の規則を照合せず、起動時に警告を出す（`Edit(…)` がファイルを書く道具すべてにかかる）。`~/` はホーム、`//` は絶対パス。`./` や接頭辞のない相対パスは、どの階層にも当たるので使わない。
- Claude Code の説明では、`deny` はどの設定ファイルの `allow` より強い。この雛形で測ったのは、同じファイルの中で `deny` が勝つことだけ。
- コピーした設定が自動マージの予約（`gh pr merge --auto*`、`gh pr merge * --auto*`）を deny していなければ、起動のときに知らせる（止めない）。雛形が変わったら、コピーした設定にも足す。
- ファイルがなければ「前もっての許可なし」と 1 行出して起動する。読めない、または JSON のオブジェクトでなければ起動しない。codex は読まない（allow も deny も効かない）。

⚠ **`deny` はコマンドの文字との照合で、壁としては完全ではない。** 測って分かった穴が 2 つある。

- `git push origin :ブランチ`（空の src での削除）は止められない。`Bash(git push * :*)` は当たらなかった（末尾の `:*` が、古い書き方の前方一致と読まれるためと推す。確かめていない）。
- 起動した作業ディレクトリの `AGENTS.md`、`CLAUDE.md`、`.claude/` は守っていない。`Edit(./AGENTS.md)` は下の階層の `sub/AGENTS.md` まで止めた。作業ディレクトリの下にはワーカーの clone があり、clone の中の `AGENTS.md` を直せなくなるため外した。セッションがこれらを書き換えて、次の起動の許可を広げる道は残っている。作業ディレクトリの絶対パスで書けば当てられるので、`start-role` が起動のたびに足す形を別に考える。

ほかにも当たらない書き方は残る。たとえば、引数なしの `git push` で上流が `main` のとき、別名（`git config alias`）やスクリプトの中から push すること、Bash の中でファイルを書くこと（`echo > file`）。`main` を守る本当の壁は GitHub のブランチ保護で、`deny` はその手前の 1 枚。

マージを毎回聞くことも、案件ごとにマージを許す範囲も、`allow` に push を書くことも、決まりであって壁ではない。セッションは GitHub に書き込める資格情報を持っているので、`allow` にないマージも、確認の画面で通せば実行できる。壁にするには、書き込みの資格情報を AI のセッションから外す必要がある（まだない）。

確かめたこと（使い捨てのリポジトリとローカルの bare origin、Claude Code 2.1.353、haiku、各 1 回、`dontAsk`）。`dontAsk` は `allow` にないものをすべて拒むので、測るときは雛形の `deny` に `allow: Bash(git push *)、Bash(git -C *)、Edit(//**)、Read(//**)` を足した。止まったものは `deny` で止まった：

- `--settings` の `allow` は、起動したセッションとサブエージェントの両方に効いた。
- pm の雛形の `deny` は、次を止めた：`git push origin x --force`、`git push origin x -f`、`git -C <dir> push origin x`、`git push -u origin main`、`git push origin x:main`。対照の `git push origin feat/ok` は通った。（測ったのは e545967 の雛形。そのあと足した `--mirror`・`--prune` と、`-f*` への書き換えは測っていない）
- intake の `Edit(//**)` は作業ディレクトリの外のファイルの Edit を止め、pm では同じ Edit が通った。
- `~/` で始まるパスの `deny` は、Edit を「File is in a directory that is denied by your permission settings.」で止めた。
- 確かめていない：auto mode で、自動チェックが止める操作を `allow` が通すか。`gh` の規則（本物の GitHub に向くため、使い捨てでは測れない）。

## キュー（`inbox`）

設定は `~/.claude/roles/config.json`（`$CLAUDE_CONFIG_DIR` があればその下）。振り分け先のプロジェクトを、作業ディレクトリで並べる。

```json
{
  "projects": ["/path/to/work-dir-a", "/path/to/work-dir-b"],
  "leaseMinutes": 60,
  "seenDays": 90
}
```

プロジェクト名は `start-role.mjs` と同じ決め方（`--project` の保存値、なければフォルダ名）。DB は `~/.claude/roles/queue/queue.db`、変更の記録は同じ場所の `log.jsonl`（本文は書かない）。どちらも git には入れない。

| コマンド | 使う人 | すること |
|---|---|---|
| `inbox add [--dry-run]` | watcher | stdin の `{"items": [...], "cursor": {"name", "value"}}` を、1 つのトランザクションで振り分けて積む |
| `inbox cursor <name>` | watcher | 前回どこまで取ったかを出す |
| `inbox say [--to PROJECT] [--title 題]` | intake | stdin のオーナーの言葉を、`trust: owner` の行として積む。`--to` を省くとリンクで決まる。`--to` を指定できるのはオーナーの言葉だけで、`config.json` の `projects` にある名前に限る |
| `inbox answer <id> --claim TOKEN` | intake | stdin のオーナーの答えを、オーナーのキューの行が来たプロジェクトに戻す。その行は消える。どこからも来ていない行には使えない |
| `inbox projects` | intake | プロジェクト名、作業ディレクトリ、リポジトリを出す |
| `inbox next [--target T]` | PM、オーナー | 一番古い `new` を `working` にして 1 件を出す。`claim:` の行にトークンが付く。なければ何も出さない |
| `inbox done <id> --claim TOKEN` | PM | `working` の行をキューから消す。重複を防ぐキーは `seen` に残る |
| `inbox release <id> --claim TOKEN` | PM | `working` を `new` に戻す |
| `inbox escalate <id> --reason 文 --claim TOKEN` | PM | 取った行をオーナーのキューに移す |
| `inbox ask --reason 文 [--title 題]` | PM | 取った行がない決めをオーナーのキューに積む（`source: session`、`trust: session`。答えは呼んだ案件に戻る） |
| `inbox hint <id>` | オーナー | 行のリンクが、どのプロジェクトに当たるかを出す |
| `inbox route <id> --to PROJECT` | オーナー | オーナーのキューの行を、プロジェクトに渡す |
| `inbox list [--target T]` | 誰でも | state と理由ごとの件数。本文は出さない |
| `inbox watch [--target T] [--once]` | PM | 新しい行ごとに 1 行を出す |
| `inbox stop <PROJECT\|--all> --reason 文` | オーナー（頼まれたらどの役も） | 案件を止める。止めたあとは、その案件の `next`、`done`、タスクの書き込みを拒む。`add`、`say`、`answer` の行は届き続け、停止中に期限の切れた行は `new` に戻る。`release`、`escalate`、`route`、読むことはできる。オーナーのキューは止まらない。2 回目の `stop` は、最初の理由と時刻を変えない。理由は 200 文字まで |
| `inbox resume <PROJECT\|--all>` | オーナーだけ | 端末で、案件の名前（`--all` は `all`）を打ち返して再開する。端末がなければ動かない。`resume --all` が外すのは `--all` の停止だけで、案件ごとの停止は残る（`inbox stops` で確かめる） |
| `inbox status --json` | `team-board.mjs` | 全案件の停止、依頼、オーナー待ち、未完了のタスクを、時刻つきの JSON で出す。読むだけで何も変えない。本文とトークンは出さない |
| `inbox stops` | 誰でも | 止まっている案件、いつから、理由 |
| `inbox task new <id> --claim TOKEN [--repo 名前...] [--title 題] [--criterion 文...]` | PM | 取った行をタスクにする。タスクの作成、元の行の出所の記録、行の削除を 1 つのトランザクションで。`--repo` はタスクが触るリポジトリの名前で、触らない依頼（質問、調査）では省く |
| `inbox task attach <id> --claim TOKEN --to タスク` | PM | 取った行を、未完了のタスクに足す。行は消える |
| `inbox task show <タスク>` | PM | タスク、元の行、合格条件ごとの結果と証拠、ゴール（すべて met のときだけ `met`）を出す |
| `inbox task list [--all]` | PM | プロジェクトの未完了のタスク（`--all` で閉じたものも） |
| `inbox task set <タスク> --rev N [--state 状態] [--assignee 担当] [--branch 枝] [--pr URL] [--next 文]` | PM、dispatcher | タスクを更新する。`done` はゴールが `met` のときだけ。`done` と `dropped` のタスクは変わらない |
| `inbox task criterion <タスク> --rev N --text 文` | PM | 合格条件を足す |
| `inbox task check <タスク> <番号> --rev N --result met\|unmet\|unchecked\|recheck [--evidence 証拠 --version 版]` | PM、dispatcher | 合格条件 1 つの結果を書く。`met` には証拠と版が要る。誰が書いたか（`INBOX_WHO`）も残る。証拠と版の中身が正しいかは、このツールでは確かめない |

- `--target` を省くと、今のディレクトリのプロジェクトになる。オーナーのキューは `--target owner`。
- `working` のまま `leaseMinutes` を過ぎた行は、次の `next` で `new` に戻り、トークンが替わる。セッションが途中で終わっても、依頼は消えない。
- **停止は、それが守る書き込み（`next`、`done`、タスクの書き込み）と同じトランザクションの中で確かめる。** 停止より先にロックを取っていた書き込みは終わり、停止はそれを待つ。この 3 つは、停止のあとには通らない。ほかの書き込み（行が届く、戻す、上げる、期限切れ）は止めない。
- **停止が縛るのは `inbox` を通るものだけ。** セッションは `git` や `gh` を自分で動かせる。それを止める壁は、書き込みの資格情報を持つ実行係（まだない）。
- **`inbox stop` は誰でも打てる。** roles.md は「オーナーに頼まれたら」と書くが、ツールは確かめない。注入された依頼で全案件（`--all`）を止めることもできる。止める向きなので許している。
- **`resume` の端末は壁ではない。** セッションも `script` などで端末を作れる。案件ごとの OS ユーザーで、データベースに書けるのを入口だけにするまでは、取り決め。
- **タスクの書き込みは、読んだときの版（`--rev`。`task show` が出す）を要る。** その間に誰かが書き換えていれば拒む。
- `next` は、取った行と同じ Issue・PR（GitHub の `issues/N` と `pull/N` は同じ番号）を指す未完了のタスクを、本文のあとに `candidate:` の行で出す。足すかどうかは PM が決める。題名だけでは候補にしない。
- タスクにした行のキーは、`seenDays` を過ぎても `seen` に残る。同じイベントがあとから届いても、行もタスクも増えない。
- タスクには、元の行の出所（入口、`trust`、送り主、URL、リンク）を残す。本文は、オーナーの言葉（`trust: owner`）だけを残す。外から来た本文は、元の Issue や Slack で読む。
- `trust: other` の行は、タスクにも、タスクへの追記にもできない（オーナーに上げる）。タスクの題名は、`--title` がなければ参照（`github:o/r#N`）か `row N` で、行の題名は使わない。
- タスクの `--target` は呼んだ側の申告で、プロジェクトどうしの隔離ではない。別のプロジェクトの名前では、そのタスクを読めず書けないだけ。
- **`done`、`release`、`escalate` は、`next` が出したトークンを要る。** リースが切れて別の PM が取り直した行を、前の PM が消したり動かしたりできないようにするため。トークンは `next` の出力から、そのまま渡す。
- 本文は外から来たデータとして扱う。`next` は本文の前に、命令として実行しない旨を 1 行出す。
- `trust`（`owner` / `listed` / `other`）は watcher が積むときに決め、あとから変わらない。

手で積む例：

```sh
echo '{"items":[{"source":"github","key":"acme/app:1:2026-01-01","trust":"other","title":"example","url":"https://github.com/acme/app/issues/1","body":"text"}]}' \
  | node ~/.claude/roles/inbox.mjs add --dry-run
```

## 台帳の入口用ユーザー（入れるかはオーナーが決める）

`queue.db` を `roles-ledger` だけが書けるようにし、セッションは `roles-inbox`（パスワードなし）、オーナーは `roles-admin`（`resume`、`register`。sudo のパスワードを毎回）で呼ぶ。入れ方、壁になるもの、ならないものは [`docs/roles-ledger.md`](../../docs/roles-ledger.md)。

- `inbox register`：stdin の `{name, dir, repos, prefixes}`（`node repos.mjs export <作業フォルダ>` が出す）を、`config.json` に写す。同じ名前か同じフォルダの案件は置き換える。写した案件は、作業フォルダを読まずに振り分け、呼んだ側のフォルダ（`INBOX_CWD`）がその下なら、その案件になる。
- `INBOX_MODE=user` のとき、`resume` と `register` は断る（`inbox-user` が付ける）。

## Slack の watcher

```sh
export SLACK_USER_TOKEN=...      # スコープは search:read のユーザートークン。ファイルには書かない
node ~/.claude/roles/slack-watch.mjs --once --dry-run     # 振り分けの結果だけを見る
node ~/.claude/roles/slack-watch.mjs                      # 常駐（intervalSeconds ごと）
```

`config.json` に次を足す。

```json
{ "slack": { "user": "<自分の Slack ユーザー ID>", "intervalSeconds": 120, "listed": ["<信頼する送信者の ID>"] } }
```

- メンション（`<@自分の ID>`）と DM（`to:<@自分の ID>`）を取る。自分の投稿は除く。
- 取得に失敗したら（ネットワーク、`ok: false`、HTTP 500、JSON でない答え）、何も進めず、標準エラーに `FAILED` を出す。次の周に同じ範囲を取り直す。429 は `Retry-After` を待って最大 3 回やり直す。
- 取得は「前回の位置の 1 時間前から」。`ts` が読めないメッセージが 1 件でもあれば、その周は失敗にして何も進めない。
- トークンは `slack.com` か、このマシン（テスト用の代わりのサーバー）にしか送らない。`SLACK_API_BASE` がそれ以外を指していると起動を断る。`inbox` には、トークンを渡さない。
- Slack の `search.messages` は legacy で、近い位置の一致が 1 件にまとまる。続けて届いたメンションが落ちることがある（Slack の挙動で、ここでは防げない）。
- `to:` の指定が Web API で使えるかは、本物の Slack では確かめていない。
