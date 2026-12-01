export const changeDevelopmentLinkLabels = {
    pullRequest: 'GitHub pull request',
    deployment: 'GitHub deployment',
    run: 'GitHub Actions run',
    jiraIssue: 'Jira issue',
    vectorIssue: 'Vector issue',
} as const;

export type ChangeDevelopmentLink = keyof typeof changeDevelopmentLinkLabels;
export const changeDevelopmentLinkFields = Object.keys(changeDevelopmentLinkLabels) as ChangeDevelopmentLink[];

const repository = '/[a-zA-Z0-9-]+/[a-zA-Z0-9_.-]+';
const githubPaths = {
    pullRequest: new RegExp(`^${repository}/pull/[1-9][0-9]*/?$`),
    deployment: new RegExp(`^${repository}/deployments/[1-9][0-9]*/?$`),
    run: new RegExp(`^${repository}/actions/runs/[1-9][0-9]*/?$`),
};

// Also validate when rendering records that may have come from an older archive.
export function changeDevelopmentUrl(field: ChangeDevelopmentLink, value: unknown) {
    if (typeof value !== 'string') return null;
    const input = value.trim();
    if (input.length > 2048 || !/^https:\/\/[^/?#]/i.test(input) || /[\s\\]/.test(input)) return null;
    let url: URL;
    try { url = new URL(input); }
    catch { return null; }
    if (url.username || url.password) return null;
    if (field !== 'jiraIssue' && field !== 'vectorIssue' &&
        (url.origin !== 'https://github.com' || !githubPaths[field].test(url.pathname))) return null;
    return url.href;
}
