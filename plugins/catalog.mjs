// The maker's official MCP address, setup guide, and whether one-click OAuth (PRM + AS + PKCE S256 + DCR) is published.
const GOOGLE_PERSONAL_DESKTOP_URL = 'https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true';
const GOOGLE_CLIENTS_URL = 'https://console.cloud.google.com/auth/clients';

const googleGuide = (name) => Object.freeze({
  kind: 'googleOAuth',
  time: 'Takes about 2 minutes (creating the Google Cloud project takes up to 1 minute).',
  placeholder: 'Paste client_secret_*.json or Client ID + Secret',
  steps: Object.freeze([
    Object.freeze({
      text: 'Open Google’s personal setup page (Desktop app is pre-selected), choose Create a new project, agree to the policy, and click Continue.',
      button: 'Open Google setup',
      url: GOOGLE_PERSONAL_DESKTOP_URL,
    }),
    Object.freeze({
      text: 'Click Download JSON (or copy Client ID and Client Secret), paste it below, and click Connect — Crew opens Google sign-in in your browser.',
      button: 'View OAuth clients',
      url: GOOGLE_CLIENTS_URL,
    }),
  ]),
});

const SLACK_MANIFEST = JSON.stringify({
  _metadata: { major_version: 2, minor_version: 1 },
  display_information: { name: 'Crew Slack' },
  oauth_config: {
    redirect_urls: ['http://127.0.0.1', 'http://localhost'],
    scopes: {
      user: [
        'channels:history',
        'channels:read',
        'chat:write',
        'files:read',
        'groups:history',
        'groups:read',
        'im:history',
        'im:read',
        'mpim:history',
        'mpim:read',
        'search:read.files',
        'search:read.im',
        'search:read.mpim',
        'search:read.private',
        'search:read.public',
        'users:read',
      ],
    },
  },
  settings: { org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: false },
}, null, 2);

const SLACK_CREATE_URL = 'https://api.slack.com/apps?new_app=1&manifest_json=' + encodeURIComponent(SLACK_MANIFEST);

export const catalog = [
  ['github','GitHub','Find code and review pull requests.','https://api.githubcopilot.com/mcp/','https://docs.github.com/en/copilot/how-tos/copilot-in-your-ide/customize-copilot/extend-copilot-with-tools-and-context/set-up-the-github-mcp-server',false,{
    keyUrl:'https://github.com/settings/tokens',
    keyHint:'Create a personal access token on GitHub, then paste it here.',
    guide: Object.freeze({
      kind: 'key',
      placeholder: 'Paste GitHub token (ghp_… or github_pat_…)',
      steps: Object.freeze([
        Object.freeze({
          text: 'Create a personal access token on GitHub (select repo for private repositories), then paste it below.',
          button: 'Open GitHub tokens',
          url: 'https://github.com/settings/tokens',
        }),
      ]),
    }),
  }],
  ['notion','Notion','Search pages and update your workspace.','https://mcp.notion.com/mcp','https://developers.notion.com/guides/mcp/get-started-with-mcp',true,{cimd:true}],
  ['supabase','Supabase','Inspect projects and work with database tables.','https://mcp.supabase.com/mcp','https://supabase.com/docs/guides/ai-tools/mcp',true],
  ['figma','Figma','Read designs and inspect components.','https://mcp.figma.com/mcp','https://developers.figma.com/docs/figma-mcp-server/remote-server-installation/',true],
  ['linear','Linear','Find issues and track project progress.','https://mcp.linear.app/mcp','https://linear.app/docs/mcp',true,{cimd:true}],
  ['drive','Google Drive','Find files in your Drive.','https://drivemcp.googleapis.com/mcp/v1','https://developers.google.com/workspace/guides/configure-mcp-servers/',false,{
    keyUrl: GOOGLE_PERSONAL_DESKTOP_URL,
    keyHint: 'Takes ~2 minutes with your own Google OAuth client, or connect in Claude.',
    guide: googleGuide('Google Drive'),
  }],
  ['gmail','Gmail','Search mail and prepare replies.','https://gmailmcp.googleapis.com/mcp/v1','https://developers.google.com/workspace/guides/configure-mcp-servers/',false,{
    keyUrl: GOOGLE_PERSONAL_DESKTOP_URL,
    keyHint: 'Takes ~2 minutes with your own Google OAuth client, or connect in Claude.',
    guide: googleGuide('Gmail'),
  }],
  ['calendar','Google Calendar','Check schedules and create events.','https://calendarmcp.googleapis.com/mcp/v1','https://developers.google.com/workspace/guides/configure-mcp-servers/',false,{
    keyUrl: GOOGLE_PERSONAL_DESKTOP_URL,
    keyHint: 'Takes ~2 minutes with your own Google OAuth client, or connect in Claude.',
    guide: googleGuide('Google Calendar'),
  }],
  ['cloudflare','Cloudflare','Manage domains and Workers.','https://mcp.cloudflare.com/mcp','https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/',true,{cimd:true}],
  ['netlify','Netlify','Check sites and their deploys.','https://mcp.netlify.com/mcp','https://docs.netlify.com/build/build-with-ai/agent-setup-guides/agent-setup-overview/',true],
  ['render','Render','Inspect services and deployment logs.','https://mcp.render.com/mcp','https://render.com/docs/mcp-server',false,{
    keyUrl:'https://dashboard.render.com/u/settings?add-api-key',
    keyHint:'Make an API key in Render Account Settings, then paste it here.',
    guide: Object.freeze({
      kind: 'key',
      codexOAuth: true,
      placeholder: 'Paste Render API key (rnd_…)',
      steps: Object.freeze([
        Object.freeze({
          text: 'Create an API key in Render Account Settings, then paste it below.',
          button: 'Open Render API keys',
          url: 'https://dashboard.render.com/u/settings?add-api-key',
        }),
      ]),
    }),
  }],
  ['vercel','Vercel','Review deployments and build logs.','https://mcp.vercel.com','https://vercel.com/docs/agent-resources/vercel-mcp',true,{cimd:true}],
  ['resend','Resend','Manage email and check delivery.','https://mcp.resend.com/mcp','https://resend.com/docs/mcp-server',true,{cimd:true}],
  ['postiz','Postiz','Schedule posts across your social accounts.','https://mcp.postiz.com/mcp-oauth-dynamic','https://docs.postiz.com/mcp/introduction',true],
  ['elevenlabs','ElevenLabs','Create voiceovers from text.','https://api.elevenlabs.io/v1/mcp','https://elevenlabs.io/docs/eleven-api/resources/mcp-server',false,{cimd:true,keyHint:'Needs a public app metadata URL (CIMD), or connect in Claude.'}],
  ['canva','Canva','Find designs and prepare presentations.','https://mcp.canva.com/mcp','https://www.canva.com/help/mcp-agent-setup/',true,{cimd:true}],
  ['slack','Slack','Search conversations and send updates.','https://mcp.slack.com/mcp','https://docs.slack.dev/ai/slack-mcp-server/',false,{
    keyUrl:'https://api.slack.com/apps',
    keyHint:'Create a Slack app from the manifest, turn on Slack MCP Server, and paste your xoxp- token.',
    guide: Object.freeze({
      kind: 'key',
      placeholder: 'Paste User OAuth Token (xoxp-…)',
      steps: Object.freeze([
        Object.freeze({
          text: 'Copy the prepared Slack app manifest and create the app at api.slack.com/apps.',
          copyLabel: 'Copy manifest',
          copy: SLACK_MANIFEST,
          button: 'Open api.slack.com/apps',
          url: SLACK_CREATE_URL,
        }),
        Object.freeze({
          text: 'In your app: open Agents to turn on Slack MCP Server, click Install to Workspace under OAuth & Permissions, then paste the xoxp- token below.',
          button: 'Open api.slack.com/apps',
          url: 'https://api.slack.com/apps',
        }),
      ]),
    }),
  }],
  ['higgsfield','Higgsfield','Generate images and videos with AI.','https://mcp.higgsfield.ai/mcp','https://higgsfield.ai',true,{cimd:true}],
  ['stripe','Stripe','Inspect payments, customers, and subscriptions.','https://mcp.stripe.com','https://docs.stripe.com/mcp',true],
  ['sentry','Sentry','Debug errors, traces, and release health.','https://mcp.sentry.dev/mcp','https://mcp.sentry.dev',true,{cimd:true}],
  ['atlassian','Atlassian','Search and update Jira issues and Confluence pages.','https://mcp.atlassian.com/v2/mcp','https://support.atlassian.com/atlassian-ai-gateway/docs/get-started-with-the-atlassian-remote-mcp-server/',true,{cimd:true}],
  ['intercom','Intercom','Search conversations, tickets, and help articles.','https://mcp.intercom.com/mcp','https://developers.intercom.com',true],
  ['webflow','Webflow','Update Webflow sites, CMS items, and designs.','https://mcp.webflow.com/mcp','https://developers.webflow.com',true],
].map(([id,name,summary,url,source,oneClick,extra = {}]) => Object.freeze({id,name,summary,url,source,oneClick,...extra}));
