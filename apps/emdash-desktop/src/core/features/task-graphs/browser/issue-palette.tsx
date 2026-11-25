import { Input, Select, Spinner } from '@emdash/ui/react/primitives';
import { Check, GripVertical, Plus } from 'lucide-react';
import { useState } from 'react';
import {
  getIntegrationName,
  preferredIssueProvider,
} from '@core/features/integrations/api/browser/integration-display';
import { useConnectedIssueProviders } from '@core/features/integrations/api/browser/use-connected-issue-providers';
import { useIssues } from '@core/features/integrations/api/browser/use-issues';
import { IntegrationIcon } from '@core/features/integrations/contributions/browser/integration-icon';
import { useIntegrationsContext } from '@core/features/integrations/contributions/browser/integrations-provider';
import type { IssueProviderType } from '@core/primitives/issue-providers/api';
import { linkedIssueDisplayIdentifier, type LinkedIssue } from '@core/primitives/linked-issues/api';
import { cn } from '@core/primitives/styling/browser/cn';
import { ISSUE_DRAG_MIME } from './graph-canvas';
import { issueKey } from './use-graph-editor';

export type IssuePaletteProps = {
  projectId: string;
  projectPath?: string;
  repositoryUrl?: string;
  repositoryProvider?: string;
  /** Issue keys (see `issueKey`) already on the canvas. */
  usedIssueKeys: ReadonlySet<string>;
  onAddIssue(issue: LinkedIssue): void;
};

/**
 * Lists issues from every connected issue integration (Jira, GitHub, Linear, …)
 * so they can be dragged onto the graph canvas.
 */
export function IssuePalette({
  projectId,
  projectPath,
  repositoryUrl,
  repositoryProvider,
  usedIssueKeys,
  onAddIssue,
}: IssuePaletteProps) {
  const { integrationById } = useIntegrationsContext();
  const { connectedProviders, hasAnyIssueIntegration, isProviderUsable, isCheckingConnections } =
    useConnectedIssueProviders({ projectId, projectPath, repositoryUrl, repositoryProvider });
  const [selected, setSelected] = useState<IssueProviderType | null>(null);
  const provider = preferredIssueProvider(selected, connectedProviders, repositoryProvider);
  const { issues, isLoading, isSearching, error, accountUnavailable, searchTerm, setSearchTerm } =
    useIssues(provider, { projectId, projectPath, repositoryUrl, enabled: !!provider });

  if (!hasAnyIssueIntegration && !isCheckingConnections) {
    return (
      <div className="flex flex-col gap-1 p-3 text-sm text-foreground-muted">
        <p>No issue integrations are connected.</p>
        <p className="text-xs text-foreground-passive">
          Connect Jira, GitHub, Linear or another tracker in Settings → Integrations to add issues
          to a graph.
        </p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex items-center gap-1.5">
        {connectedProviders.length > 1 && provider ? (
          <Select.Root
            value={provider}
            onValueChange={(value) => value && setSelected(value as IssueProviderType)}
          >
            <Select.Trigger aria-label="Issue source" className="w-auto shrink-0 gap-1.5 px-2">
              <IntegrationIcon provider={provider} size={14} />
            </Select.Trigger>
            <Select.Content>
              {connectedProviders.map((candidate) => (
                <Select.Item
                  key={candidate}
                  value={candidate}
                  disabled={!isProviderUsable(candidate)}
                >
                  <IntegrationIcon provider={candidate} size={16} />
                  <span>{getIntegrationName(integrationById, candidate)}</span>
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        ) : (
          provider && (
            <span
              className="flex shrink-0 items-center px-1"
              title={getIntegrationName(integrationById, provider)}
            >
              <IntegrationIcon provider={provider} size={14} />
            </span>
          )
        )}
        <Input
          value={searchTerm}
          onChange={(event) => setSearchTerm(event.target.value)}
          placeholder="Search issues…"
          aria-label="Search issues"
          className="min-w-0 flex-1"
        />
      </div>
      <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
        {(isLoading || isSearching || isCheckingConnections) && (
          <div className="flex justify-center py-4">
            <Spinner />
          </div>
        )}
        {(error || accountUnavailable) && (
          <p className="px-1 py-2 text-xs text-foreground-error">
            {accountUnavailable?.message ?? error}
          </p>
        )}
        {!isLoading && !error && issues.length === 0 && (
          <p className="px-1 py-2 text-xs text-foreground-passive">No issues found.</p>
        )}
        <ul className="flex flex-col gap-1">
          {issues.map((issue) => {
            const used = usedIssueKeys.has(issueKey(issue));
            const identifier = linkedIssueDisplayIdentifier(issue);
            return (
              <li
                key={issueKey(issue)}
                draggable={!used}
                onDragStart={(event) => {
                  event.dataTransfer.setData(ISSUE_DRAG_MIME, JSON.stringify(issue));
                  event.dataTransfer.effectAllowed = 'copy';
                }}
                className={cn(
                  'group flex items-start gap-1.5 rounded-md border border-transparent px-1.5 py-1.5 text-sm',
                  used
                    ? 'opacity-50'
                    : 'cursor-grab hover:border-border hover:bg-background-1 active:cursor-grabbing'
                )}
                title={used ? 'Already in this graph' : 'Drag onto the canvas'}
              >
                <GripVertical className="mt-0.5 size-3.5 shrink-0 text-foreground-passive" />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="flex items-center gap-1.5 text-xs text-foreground-muted">
                    {identifier}
                    {issue.status && (
                      <span className="truncate text-foreground-passive">· {issue.status}</span>
                    )}
                  </span>
                  <span className="line-clamp-2 text-foreground">{issue.title}</span>
                </div>
                {used ? (
                  <Check className="mt-0.5 size-3.5 shrink-0 text-foreground-success" />
                ) : (
                  <button
                    type="button"
                    aria-label={`Add ${identifier ?? issue.title} to graph`}
                    className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded text-foreground-muted opacity-0 group-hover:opacity-100 hover:bg-background-2 hover:text-foreground"
                    onClick={() => onAddIssue(issue)}
                  >
                    <Plus className="size-3.5" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
