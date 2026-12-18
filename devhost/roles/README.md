# 役ごとのセッション起動

ここに置いたファイルは、`make deploy ROLE=devhost` で `~/.claude/roles/` に symlink される。
役の中身（`roles.md`）を直すときは、このリポジトリのファイルを直す。

```sh
node devhost/roles/selftest.mjs     # node と git だけで確かめる
make deploy ROLE=devhost
```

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
```

`名前:` を省くと、URL の最後の部分が名前になる。URL にパスワードやトークンは書かない。

## 起動

作業ディレクトリで、役ごとに端末を開いて実行する。

```sh
node ~/.claude\roles\start-role.mjs pm
node ~/.claude/roles/start-role.mjs dispatcher
node ~/.claude/roles/start-role.mjs reviewer          # Codex なら reviewer codex
```

- `--dry-run`：何も作らず、起動する形だけを出す。
- `--project NAME`：セッション名の頭を決める。フォルダ名が同じ案件があるときに使う。一度指定すれば `.roles/project` に残る。
- コードは役とワーカーごとに `.roles/<名前>/<リポジトリ>` に clone する。自動では消さない。
