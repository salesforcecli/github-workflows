---
name: workflow-validator
description: Work on this repo's GitHub Actions YAML validator (scripts/validateActions.mts, npm run check:actions / test:actions, .github/workflows/validateActions.yml) built on @actions/workflow-parser. Use when the validator fails or misbehaves, when adding a check, when changing how reusable-workflow refs are resolved, or when upgrading @actions/workflow-parser (includes a checklist of workarounds a new release may let you delete).
---

# Workflow validator

## Why it exists

[#205](https://github.com/salesforcecli/github-workflows/pull/205) removed inputs from `ctcOpen.yml` / `ctcClose.yml` that `npmPublish.yml` still passed. GitHub rejects the whole run (`startup_failure`) when a caller passes an input or secret the reusable workflow does not declare, **even when the calling job has `if: false`**. Every repo calling `npmPublish.yml@main` broke. The validator catches that class of bug on PRs.

## Files

| File | Role |
| --- | --- |
| `scripts/validateActions.mts` | The validator. Run directly by Node 24+ (type stripping, no build step). |
| `scripts/validateActions.test.mts` | `node:test` suite. Each test writes a fake repo to a temp dir and runs the script as a child process. |
| `.github/workflows/validateActions.yml` | PR job: `npm ci`, `check:actions`, `test:actions`. |
| `package.json` | `@actions/workflow-parser` pinned to an **exact** version (0.x, frequent releases). `engines.node >=24`. |

```bash
npm install
npm run check:actions   # whole repo, prints "Validated N workflows and M actions; K errors."
npm run test:actions
```

## How it works

1. A `module.registerHooks` load hook serves the parser's two bundled JSON schemas as ES modules (see workaround 1). The parser is then loaded with `await import()`. A static import would be hoisted above the hook and fail.
2. Each `.github/workflows/*.{yml,yaml}`: `parseWorkflow`, then `convertWorkflowTemplate(..., { fetchReusableWorkflowDepth: 1, errorPolicy: TRY_CONVERSION })`. Conversion is what compares a job's `with:` / `secrets:` against the called workflow's `on.workflow_call` (undefined input, missing required input, undeclared secret).
3. Each `.github/actions/**/action.{yml,yaml}`: `parseAction`.
4. `fileProvider.getFileContent` resolves job-level `uses:` (reusable workflows) through `isLocal`:
   - `./.github/workflows/x.yml` and `salesforcecli/github-workflows/.github/workflows/x.yml@<branch or tag>` are read from **this checkout**, so a PR that changes caller and callee together is validated as a unit, with no network. Any branch counts, not just `@main`: when testing, a caller often points at the PR's own branch. (The repo has no tags today. If tags are introduced, a `@v1` would also be checked against the checkout.)
   - Anything else (other repos, or this repo pinned to a full 40-character commit SHA) throws. The parser turns that into `Unable to find reusable workflow`, which the script drops **only** when the error's `range` is the same object as that job's `ref.range`. A `./` ref to a missing file still fails.
5. Step-level `uses:` (actions like `actions/checkout@v6`) is never fetched. Only its syntax is checked.

## Known gaps (as of 0.3.62)

Not caught by the parser. Each was tested.

- Wrong input type (string passed to `type: number`).
- `uses: actions/checkout` with no `@ref`, or a ref that does not exist.
- A called workflow reading an input it never declares (`${{ inputs.ghost }}`).
- `paths:` / `paths-ignore:` globs matching no files.
- Shell problems inside `run:` (no shellcheck).
- Inputs/secrets passed to reusable workflows in other repos, or to this repo pinned to a commit SHA (not resolved, see above).
- A self-reference to a branch other than the PR's own is checked against the checkout, not that branch's contents.
- Nested reusable workflows beyond depth 1.

Also: `runs-on: 42` is accepted. This is GitHub's own parser, so it matches what GitHub accepts.

## Making changes

- **Add a check the parser lacks:** add it after the parser loops, append to `errors` as `file: message`, and add a test. Prefer the parser's data (`template.jobs`) over re-parsing YAML.
- **Change ref resolution:** edit `isLocal` only. `getFileContent` and the skip filter both use it, so they cannot disagree.
- **Error text in tests:** tests match parser messages (for example `Invalid input, X is not defined in the referenced workflow`, `Input X is required`, `Invalid secret, X is not defined`). An upgrade that rewords them breaks tests, not behavior. Update the regexes.
- **Regression check for the original bug:** on a temp copy, revert `b2dedce` (the #205 caller fix). Expect exactly 9 errors (3 inputs times 3 jobs in `npmPublish.yml`). The count may change if `npmPublish.yml` changes.
  ```bash
  T=$(mktemp -d); cp -R .github "$T"/
  git diff b2dedce^ b2dedce -- .github | (cd "$T" && patch -s -R -p1)
  (cd "$T" && node "$OLDPWD/scripts/validateActions.mts"); rm -rf "$T"
  ```

## Upgrading @actions/workflow-parser

Run the checker first. It is read-only and downloads the tarball to a temp dir:

```bash
.agents/skills/workflow-validator/check-upgrade.sh          # latest
.agents/skills/workflow-validator/check-upgrade.sh 0.3.70   # specific version
```

Workarounds it reports on:

| # | Workaround in `validateActions.mts` | Removable when | How to remove |
| --- | --- | --- | --- |
| 1 | `registerHooks` JSON loader hook | `dist/workflows/workflow-schema.js` and `dist/actions/action-schema.js` import JSON with `with { type: "json" }`. Upstream: [actions/languageservices#387](https://github.com/actions/languageservices/issues/387). | Delete the hook. Switch the `await import()` calls to static imports. |
| 2 | `TRY_CONVERSION = 1` | `ErrorPolicy` is exported from the package root. | `import { ErrorPolicy } ...` and use `ErrorPolicy.TryConversion`. |
| 3 | Deep imports `@actions/workflow-parser/actions/index` and `.../workflows/file-reference` | `parseAction` / `parseFileReference` are exported from the root. | Import from the root. If the checker reports a deep path **missing**, fix this before anything else. |
| 4 | `UNRESOLVED` message string | Never removable by itself. Breaks if the text changes. | If CHANGED, update the constant and confirm the "does not resolve reusable workflows outside this checkout" tests still pass. |
| 5 | Depth-1 reusable workflow fetch | Converter docs no longer say "only 0 or 1". | Consider a higher `fetchReusableWorkflowDepth`, and add a nested-call test. |

Then:

1. Set the exact version in `package.json`, run `npm install`, and commit the lockfile.
2. Review the lockfile diff for new transitive dependencies.
3. `npm run check:actions` (expect 0 errors), `npm run test:actions`, and the b2dedce regression above.
4. Re-test the **Known gaps**. If a new release catches one, add a test for it and remove it from that list.
5. Update this skill: the "as of" version in Known gaps and anything the checker reported as REMOVABLE that you removed.
