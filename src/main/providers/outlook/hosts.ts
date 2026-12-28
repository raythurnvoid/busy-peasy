// Exact hosts the Outlook window may show in its main frame. Subresources and iframes are not checked.
export const OUTLOOK_HOSTS = new Set([
  'login.microsoftonline.com',
  'login.microsoft.com',
  'login.live.com',
  'outlook.cloud.microsoft',
  'outlook.office.com',
  'outlook.office365.com',
  'autologon.microsoftazuread-sso.com',
  'device.login.microsoftonline.com',
  'mysignins.microsoft.com'
])
