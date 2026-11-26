/**
 * Send a plain-text alert message to a Discord webhook URL.
 * Never throws so webhook failures do not crash the attendance loop.
 */
export async function sendDiscordAlert(
  webhookUrl: string | undefined,
  message: string,
): Promise<boolean> {
  if (!webhookUrl) {
    return false;
  }

  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: message }),
    });

    if (!response.ok) {
      console.error(
        `[notify] Discord webhook returned HTTP ${response.status} ${response.statusText}`,
      );
      return false;
    }

    return true;
  } catch (err) {
    console.error('[notify] Failed to send Discord webhook:', err);
    return false;
  }
}
