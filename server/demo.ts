// DEMO=1 runs the app without GitLab or Claude: a small in-memory GitLab
// (server/gitlab-fake.ts) and a scripted Claude (server/agent-fake.ts), so
// the flow can be tried and checked without a token and without spending any.
export const demo = () => process.env.DEMO === "1"
