// Stands in for `vitest` where a panel's page uses a test's made-up vault: a mock is the function it is given.
export const vi = { fn: <T>(run?: T): T => (run ?? (() => undefined)) as T };
