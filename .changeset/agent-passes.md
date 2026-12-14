---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/builder": patch
"@nextlyhq/module-specifiers": patch
---

The command line can ask a site for an agent pass (@experimental): a pass of its own for an agent it runs, made from the person's command line sign-in, so the agent never holds the person's sign-in. The command line sends its sign-in's token to `POST /api/cli-sign-in/agent-pass` with the agent's name and machine, and gets a pass for the command door.

- A pass lasts 4 hours, and never past the sign-in it came from. Its record says it is an agent pass, for which agent ("an agent" when the command line names none), for whom, for which door, on which machine and from which sign-in. Every call one pass makes is one agent session in the Activity log.
- A pass is made only from a person's own sign-in, never from another pass, and never while AI access is Off or `NEXTLY_AI=off` or the config's `ai: "off"` holds it there: the refusal, `AGENT_PASS_AI_ACCESS_OFF`, names the switch.
- A pass acts for its person, within what that person may do and within the AI access level. A super-admin's agent has the person's reach, and a collection closed to super-admin stays closed to it.
- The command door refuses a pass on its next call once it has ended, been revoked, its sign-in has been signed out or revoked, or its person deactivated.
- Some acts are kept for a person. An operation can now be marked `personOnly` (@experimental): the command door runs it only for a person's own sign-in, and refuses it to an agent pass and an API key with `OPERATION_KEPT_FOR_PERSON`, at every AI access level.
