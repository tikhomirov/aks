import { TrackerAdapter } from '../adapter.mjs';

function accountConfig(account) {
  try {
    const parsed = JSON.parse(account.config ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export class JiraAdapter extends TrackerAdapter {
  get capabilities() {
    return ['issues', 'comments', 'attachments', 'statuses', 'labels', 'assignee', 'priority'];
  }

  async verify() {
    const response = await this.http.get('/rest/api/2/myself');
    const data = response.data && typeof response.data === 'object' ? response.data : {};
    const config = accountConfig(this.account);
    return {
      deployment: config.deployment ?? 'server',
      apiVersion: '2',
      user: {
        name: data.name ?? data.accountId ?? null,
        displayName: data.displayName ?? null,
        emailAddress: data.emailAddress ?? null,
      },
    };
  }
}

export function createJiraAdapter({ account, http }) {
  return new JiraAdapter({ account, http });
}
