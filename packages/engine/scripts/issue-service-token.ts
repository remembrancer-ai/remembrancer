#!/usr/bin/env tsx
// Issues or revokes a service token from a checkout: npx tsx scripts/issue-service-token.ts
// --name <slug>. The command and its options are in src/auth/issue-service-token.ts, which the
// build compiles so an installed copy can run it without tsx.
import { main } from '../src/auth/issue-service-token.js';

main();
