# Security

Please report vulnerabilities privately through GitHub's "Report a vulnerability" link on this repository. Do not open a public issue for them. We aim to acknowledge reports within three working days.

## Model

- **Credentials.** Slack tokens and connector credentials are encrypted at rest with AES-GCM under `SECRET_KEY`. They are opened only inside the Worker at call time and never returned by the API.
- **The sandbox.** It holds no credentials. Treat it as untrusted: agents run arbitrary code there, as root.
- **Untrusted content.** Web pages, MCP results and messages from other channels are fenced with a per-call nonce and scanned for injection attempts. A session that has read them can only propose memory, which then waits for an admin to approve it.
- **Conversation access.** Every signed-in member can read every conversation in the workspace. API keys only reach their own agent's API conversations.
- **Slack.** Requests are verified per agent with that agent's signing secret, within a five-minute window, and only events from the workspace pinned on first contact are accepted.
