---
name: workflow-yaml-safety
description: Conventions for writing or editing GitHub Actions workflow and action YAML in this repo safely. Use whenever you add or change a `run:` shell step or an `actions/github-script` `script:` that reads inputs, outputs, or event data, to avoid script injection through `${{ }}` expressions.
---

# Workflow YAML safety

`${{ }}` expressions are expanded into the script text **before** the shell or JavaScript runs. A value like an input, an output, or a branch name then becomes code. Pass values in through environment variables instead, and let the shell or Node read them as data.

## Shell scripts (`run:`)

Map each value to an `env:` entry named `INPUTS_<NAME>` (for example `githubTag` becomes `INPUTS_GITHUB_TAG`), then use the variable.

Bad:

```yaml
- run: RESPONSE=$(npm view .@${{ inputs.githubTag }} version --json --silent || echo "Not published")
```

Good:

```yaml
- env:
    INPUTS_GITHUB_TAG: ${{ inputs.githubTag }}
  run: RESPONSE=$(npm view .@$INPUTS_GITHUB_TAG version --json --silent || echo "Not published")
```

Examples in this repo: `packUploadWindows.yml` (`INPUTS_VERSION`, `INPUTS_CHANNEL`).

## `actions/github-script` (`script:`)

Same `env:` mapping, then read it from `process.env` inside a JavaScript template literal. A shell-style `$INPUTS_GITHUB_TAG` is not expanded there.

Bad:

```yaml
script: core.setFailed("The version '$INPUTS_GITHUB_TAG' has already been published to npm")
```

Good:

```yaml
script: core.setFailed(`The version '${process.env.INPUTS_GITHUB_TAG}' has already been published to npm`)
```

Example in this repo: `npmPublish.yml`.

## Where `${{ }}` is fine

Outside `run:` and `script:` the expression is evaluated by GitHub and passed as a value, not executed as code: job or step `if:`, `env:` values, `runs-on:`, and `with:` inputs to actions (other than `script:` and similar inputs an action executes).

## Related

After editing workflow or action YAML, run `npm run check:actions`. See `.agents/skills/workflow-validator/SKILL.md`.
