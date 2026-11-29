/**
 * The Slack app manifest for one agent. Each agent is its own Slack app, so it
 * shows up in Slack under its own name. Paste this into
 * https://api.slack.com/apps?new_app=1 ("From an app manifest").
 */
export const SLACK_BOT_SCOPES = [
  'app_mentions:read',
  'channels:history',
  'channels:read',
  'chat:write',
  'chat:write.public',
  'files:read',
  'files:write',
  'groups:history',
  'groups:read',
  'im:history',
  'im:read',
  'im:write',
  'mpim:history',
  'reactions:read',
  'reactions:write',
  'users:read',
  'assistant:write',
]

export function buildSlackManifest(input: { name: string; description: string; eventsUrl: string }): Record<string, unknown> {
  const name = input.name.slice(0, 35)
  return {
    display_information: {
      name,
      description: (input.description || `${name}, an AI agent for the team`).slice(0, 139),
      background_color: '#0f3d36',
    },
    features: {
      app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: false },
      bot_user: { display_name: name, always_online: true },
      assistant_view: { assistant_description: (input.description || 'Ask me anything').slice(0, 139) },
    },
    oauth_config: { scopes: { bot: SLACK_BOT_SCOPES } },
    settings: {
      event_subscriptions: {
        request_url: input.eventsUrl,
        bot_events: ['app_mention', 'message.im', 'message.channels', 'message.groups', 'message.mpim', 'assistant_thread_started'],
      },
      org_deploy_enabled: false,
      socket_mode_enabled: false,
      token_rotation_enabled: false,
    },
  }
}
