// Tracker adapter contract. The full Jira adapter lands in T-07 (AKS-29);
// T-06 only needs the registry, the provider list and verify().

export const KNOWN_PROVIDERS = Object.freeze(['jira', 'confluence', 'github']);

export const CAPABILITIES = Object.freeze([
  'issues',
  'comments',
  'attachments',
  'statuses',
  'labels',
  'assignee',
  'priority',
  'documents',
]);

export class TrackerAdapter {
  constructor({ account, http }) {
    this.account = account;
    this.http = http;
  }

  get capabilities() {
    return [];
  }

  async verify() {
    throw new Error(`${this.account.provider} adapter does not implement verify()`);
  }

  async resolveProject() {
    throw new Error(`${this.account.provider} adapter does not implement resolveProject()`);
  }

  async createIssue() {
    throw new Error(`${this.account.provider} adapter does not implement createIssue()`);
  }

  async updateIssue() {
    throw new Error(`${this.account.provider} adapter does not implement updateIssue()`);
  }

  async transitionIssue() {
    throw new Error(`${this.account.provider} adapter does not implement transitionIssue()`);
  }

  async addComment() {
    throw new Error(`${this.account.provider} adapter does not implement addComment()`);
  }

  async getIssue() {
    throw new Error(`${this.account.provider} adapter does not implement getIssue()`);
  }

  async searchIssues() {
    throw new Error(`${this.account.provider} adapter does not implement searchIssues()`);
  }
}

export class DocAdapter extends TrackerAdapter {
  async findPage() {
    throw new Error(`${this.account.provider} adapter does not implement findPage()`);
  }

  async createPage() {
    throw new Error(`${this.account.provider} adapter does not implement createPage()`);
  }

  async updatePage() {
    throw new Error(`${this.account.provider} adapter does not implement updatePage()`);
  }

  async getPage() {
    throw new Error(`${this.account.provider} adapter does not implement getPage()`);
  }
}
