interface JiraHistory {
  sourceIssueKey: string;
  jiraReporter?: string;
  jiraMessageAuthors?: Record<string, string>;
}

/** Attribution belongs to the saved history. It does not resolve a Linen account. */
export function jiraHistory(value?: string): JiraHistory | undefined {
  try {
    const context = JSON.parse(value ?? '{}');
    if (context?.importedFrom === 'jira' && context.historyOnly === true && typeof context.sourceIssueKey === 'string') {
      return {
        sourceIssueKey: context.sourceIssueKey,
        jiraReporter: typeof context.jiraReporter === 'string' ? context.jiraReporter : undefined,
        jiraMessageAuthors: context.jiraMessageAuthors,
      };
    }
  } catch {
    // Older and erased records need no import attribution.
  }
}
