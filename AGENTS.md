# Nexora Development Instructions

## Codebase navigation

- Use Graphify for structural codebase discovery
  when investigating unfamiliar modules.
- Prefer targeted queries such as:
  graphify query "registerUser" --budget 1000
- Verify graph findings against actual source files.
- Read Prisma schemas, migrations and tests directly
  when the graph lacks relevant information.
- Avoid loading the entire graph or repository
  into model context.
- Never inspect or expose real .env credentials.
- Avoid unnecessary scans of dependencies, compiled
  outputs and generated Prisma code.

## Graph maintenance

After substantial source changes, refresh locally:

graphify extract . --code-only
graphify cluster-only . --no-label

Do not use LLM-based graph extraction or cloud
indexing without explicit approval.


## Implementation strategy (Ponytail-inspired)

- Implement the smallest complete solution.
- Reuse existing functions, types and utilities.
- Preserve existing architecture and conventions.
- Prefer existing dependencies over new ones.
- Avoid speculative abstractions and unrelated refactoring.
- Do not implement features outside the requested scope.
- Keep explanations and implementation summaries concise.

## Non-negotiable requirements

- Never sacrifice security or correctness to save tokens.
- Preserve input validation and authorization.
- Preserve database integrity and transaction safety.
- Add appropriate tests for new business logic.
- Fix root causes rather than hiding symptoms.
- Never claim tests passed unless they were executed.

## Verification

Run relevant backend checks before reporting completion:

- npm run typecheck
- npm run build
- npm test
- npm audit

Integration tests must use nexora_test.
Never modify or delete development or production data
for testing purposes.

## Completion report

Report only:

1. Changes implemented.
2. Important engineering decisions.
3. Verification results.
4. Remaining risks or unresolved issues.

Do not dump complete source files into the response.
Do not commit or push without approval.