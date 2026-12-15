import { globSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

// @actions/workflow-parser imports its bundled JSON schemas without `with { type: 'json' }`,
// which Node 22+ rejects (https://github.com/actions/languageservices/issues/387).
// Serve those two files as ES modules instead of patching node_modules.
// Remove this hook once the package ships the import attribute.
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.json') && url.includes('/@actions/workflow-parser/')) {
      return {
        format: 'module',
        source: `export default ${readFileSync(fileURLToPath(url), 'utf8')};`,
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});

// Dynamic imports so they load after the hook is registered.
const { convertWorkflowTemplate, NoOperationTraceWriter, parseWorkflow } = await import('@actions/workflow-parser');
const { parseAction } = await import('@actions/workflow-parser/actions/index');
const { parseFileReference } = await import('@actions/workflow-parser/workflows/file-reference');

type FileReference = ReturnType<typeof parseFileReference>;

// Reusable workflows this checkout can answer for: ./ paths and this repo at any branch or tag
// (@main, or a test branch, which is usually the PR's own branch). A full commit SHA pins an
// exact older version, so checking it against this checkout would be misleading. Other repos
// and SHA pins are not resolved.
const FULL_SHA = /^[0-9a-f]{40}$/i;
const isLocal = (ref: FileReference): boolean =>
  !('repository' in ref) ||
  (ref.owner === 'salesforcecli' && ref.repository === 'github-workflows' && !FULL_SHA.test(ref.version));

// A malformed ref is not skipped: the parser reports it.
const isSkipped = (uses: string): boolean => {
  try {
    return !isLocal(parseFileReference(uses));
  } catch {
    return false;
  }
};

const fileProvider = {
  // Check self-references against this checkout, not the published ref, so PRs
  // validate changes to callers and callees together without network requests.
  async getFileContent(ref: FileReference) {
    if (!isLocal(ref)) throw new Error('not resolved');
    return { name: ref.path, content: readFileSync(ref.path, 'utf8') };
  },
};

// ErrorPolicy.TryConversion: keep converting after errors so every problem is reported.
const TRY_CONVERSION = 1;
const UNRESOLVED = 'Unable to find reusable workflow';
const trace = new NoOperationTraceWriter();
const errors: string[] = [];
const workflowFiles = globSync('.github/workflows/*.{yml,yaml}').sort();
const actionFiles = globSync('.github/actions/**/action.{yml,yaml}').sort();

for (const file of workflowFiles) {
  const { context, value } = parseWorkflow({ name: file, content: readFileSync(file, 'utf8') }, trace);
  // GitHub validates inputs and secrets even when the calling job's if condition is false,
  // and so does the parser.
  const template = value
    ? await convertWorkflowTemplate(context, value, fileProvider, {
        fetchReusableWorkflowDepth: 1,
        errorPolicy: TRY_CONVERSION,
      })
    : undefined;
  // Calls we deliberately do not resolve are skipped, not failed. Match on the uses: token's
  // range so a genuinely missing local workflow still fails.
  const skipped = new Set(
    (template?.jobs ?? []).flatMap((job) =>
      'ref' in job && job.ref && isSkipped(job.ref.value) ? [job.ref.range] : [],
    ),
  );
  errors.push(
    ...context.errors
      .getErrors()
      .filter((error) => !(error.rawMessage === UNRESOLVED && skipped.has(error.range)))
      .map((error) => error.message),
  );
}

for (const file of actionFiles) {
  const { context } = parseAction({ name: file, content: readFileSync(file, 'utf8') }, trace);
  errors.push(...context.errors.getErrors().map((error) => error.message));
}

for (const error of errors) console.error(error);
console.log(`Validated ${workflowFiles.length} workflows and ${actionFiles.length} actions; ${errors.length} errors.`);
process.exitCode = errors.length > 0 ? 1 : 0;
