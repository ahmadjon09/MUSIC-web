> Historical reference only. For the active Node runtime, see [deployment](./DEPLOY.md).

# unslop — the writing pass used in this repo

[unslop](https://github.com/MohamedAbdallah-14/unslop) (MIT) strips the residue that
makes text read like a model wrote it: sycophancy, stock vocabulary ("delve",
"tapestry", "seamless"), hedging stacks, tricolon padding, uniform paragraph
shapes. It keeps code, commands, URLs and facts byte-for-byte.

Vendored copy: `.claude/skills/unslop/` (the rules) and
`.claude/skills/unslop-file/` (the scripts). `SKILL.md` is the source of truth for
the rules; the scripts are the mechanical part.

## Using it

An agent that has this skill loaded applies the rules while writing. There's no
install step: `.claude/skills/` is the project-local convention, and `AGENTS.md`
points other tools at the same files.

The script does one job: rewrite a Markdown file.

```bash
cd .claude/skills/unslop-file

# Look first. --diff writes nothing.
python3 -m scripts --deterministic --diff ../../docs/PLAN.md

# Then write it (a FILE.original.md backup lands next to it).
python3 -m scripts --deterministic ../../docs/PLAN.md

# JSON audit of every rule that fired, per file.
python3 -m scripts --deterministic --report /tmp/audit.json ../../docs/PLAN.md
```

Modes: `subtle`, `balanced` (default), `full`, plus `--no-structural` and
`--no-soul` to switch off sentence splitting and contraction lifting.

## When not to run it

The regex pass is safe on prose files. It isn't safe on files where a token is
both a sentence start and a proper noun. Real examples from this repo:

| Before | Deterministic pass | Why it is wrong |
| --- | --- | --- |
| `yt-dlp is slow` | `Yt-dlp is slow` | tool name |
| `ffmpeg **7.1.5**` | `Ffmpeg **7.1.5**` | tool name |
| `` `Playlist` — id, title`` | `` `Playlist`, id, title`` | field separator, not an em-dash tic |

So: run `--diff` on a docs file, read it, and apply by hand when the diff touches
a name. For anything with a dozen command names in it (this repo's deploy guides),
write the edit yourself against `SKILL.md`. That is the LLM mode the upstream
project recommends anyway; the regex pass only exists for batch work on memory
files such as `CLAUDE.md`, `AGENTS.md` and todo lists.

## What it does not do

It doesn't check facts. Any number or name it rewrites has to be verified against
the source afterwards, and a claim it cannot verify should be flagged rather than
smoothed over. See the "Warmth–reliability tradeoff" section of
`.claude/skills/unslop/SKILL.md`.
