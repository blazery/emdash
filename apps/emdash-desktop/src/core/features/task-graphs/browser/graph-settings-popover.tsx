import type { HostRef } from '@emdash/core/primitives/host/api';
import { Button, Input, Popover, Select, Switch, Textarea } from '@emdash/ui/react/primitives';
import { Settings2 } from 'lucide-react';
import { useState } from 'react';
import { useAgents } from '@core/features/agents/api/browser/use-agents';
import {
  agentSupportsAcp,
  agentSupportsAutoApprove,
  agentSupportsInitialPromptDelivery,
} from '@core/primitives/agents/api';
import type { TaskGraphSettings } from '@core/primitives/task-graphs/api/task-graph';

const NO_AGENT = '__none__';

export type GraphSettingsPopoverProps = {
  settings: TaskGraphSettings;
  host: HostRef;
  onChange(patch: Partial<TaskGraphSettings>): void;
};

function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs font-medium text-foreground">{label}</span>
      {children}
      {hint && <span className="text-[11px] text-foreground-passive">{hint}</span>}
    </label>
  );
}

function SwitchRow({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange(checked: boolean): void;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-xs font-medium text-foreground">{label}</span>
      <Switch size="sm" checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  );
}

/** Launch settings the scheduler uses when it creates tasks for ready nodes. */
export function GraphSettingsPopover({ settings, host, onChange }: GraphSettingsPopoverProps) {
  const { data: agents } = useAgents(host);
  const [branchDraft, setBranchDraft] = useState<string | null>(null);
  const agent = agents?.find((candidate) => candidate.id === settings.agentProvider);
  const acpSupported = agentSupportsAcp(agent?.capabilities);
  const promptSupported = agentSupportsInitialPromptDelivery(agent?.capabilities);
  const autoApproveSupported = agentSupportsAutoApprove(
    agent?.capabilities,
    settings.agentTransport
  );

  const commitBranch = () => {
    if (branchDraft === null) return;
    const branch = branchDraft.trim();
    setBranchDraft(null);
    if (!branch) return;
    const current = settings.fromBranch;
    onChange({
      fromBranch:
        current?.type === 'remote'
          ? { ...current, branch }
          : { type: 'local', branch, ...(current?.remote && { remote: current.remote }) },
    });
  };

  return (
    <Popover.Root>
      <Popover.Trigger render={<Button variant="secondary" size="sm" />}>
        <Settings2 className="size-3.5" />
        Launch settings
      </Popover.Trigger>
      <Popover.Content align="end" className="flex w-80 flex-col gap-3 p-3">
        <Row
          label="Base branch"
          hint={
            settings.fromBranch?.type === 'remote'
              ? `New worktrees branch from ${settings.fromBranch.remote.name}/${settings.fromBranch.branch}.`
              : 'New task worktrees are created from this branch.'
          }
        >
          <Input
            value={branchDraft ?? settings.fromBranch?.branch ?? ''}
            placeholder="main"
            onChange={(event) => setBranchDraft(event.target.value)}
            onBlur={commitBranch}
            onKeyDown={(event) => {
              if (event.key === 'Enter') commitBranch();
            }}
          />
        </Row>
        <Row label="Agent">
          <Select.Root
            value={settings.agentProvider ?? NO_AGENT}
            onValueChange={(value) => {
              const next = !value || value === NO_AGENT ? null : String(value);
              const nextAgent = agents?.find((candidate) => candidate.id === next);
              onChange({
                agentProvider: next,
                // Fall back to the terminal transport when the agent cannot do ACP.
                agentTransport:
                  settings.agentTransport === 'acp' && agentSupportsAcp(nextAgent?.capabilities)
                    ? 'acp'
                    : 'pty',
              });
            }}
          >
            <Select.Trigger aria-label="Agent">
              <Select.Value>
                {agent?.name ?? (settings.agentProvider ? settings.agentProvider : 'No agent')}
              </Select.Value>
            </Select.Trigger>
            <Select.Content>
              <Select.Item value={NO_AGENT}>No agent (create task only)</Select.Item>
              {(agents ?? [])
                .filter((candidate) => candidate.status === 'available')
                .map((candidate) => (
                  <Select.Item key={candidate.id} value={candidate.id}>
                    {candidate.name}
                  </Select.Item>
                ))}
            </Select.Content>
          </Select.Root>
        </Row>
        {settings.agentProvider && (
          <>
            <Row
              label="Session type"
              hint={
                settings.agentTransport === 'pty' && !promptSupported
                  ? 'This agent cannot receive the issue as an initial terminal prompt.'
                  : undefined
              }
            >
              <Select.Root
                value={settings.agentTransport}
                onValueChange={(value) =>
                  value && onChange({ agentTransport: value as 'pty' | 'acp' })
                }
              >
                <Select.Trigger aria-label="Session type">
                  <Select.Value>
                    {settings.agentTransport === 'acp' ? 'Chat (ACP)' : 'Terminal'}
                  </Select.Value>
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="pty">Terminal</Select.Item>
                  <Select.Item value="acp" disabled={!acpSupported}>
                    Chat (ACP)
                  </Select.Item>
                </Select.Content>
              </Select.Root>
            </Row>
            <SwitchRow
              label="Auto-approve agent actions"
              checked={settings.autoApprove && autoApproveSupported}
              disabled={!autoApproveSupported}
              onChange={(autoApprove) => onChange({ autoApprove })}
            />
          </>
        )}
        <SwitchRow
          label="Push new branches"
          checked={settings.pushBranch}
          onChange={(pushBranch) => onChange({ pushBranch })}
        />
        <Row label="Max tasks running at once">
          <Input
            type="number"
            min={1}
            max={20}
            value={settings.maxConcurrent}
            onChange={(event) => {
              const value = Number.parseInt(event.target.value, 10);
              if (Number.isFinite(value)) {
                onChange({ maxConcurrent: Math.min(20, Math.max(1, value)) });
              }
            }}
          />
        </Row>
        <Row label="Extra agent instructions" hint="Appended after the issue details.">
          <Textarea
            rows={3}
            value={settings.extraPrompt}
            placeholder="e.g. Run the test suite before opening the PR."
            onChange={(event) => onChange({ extraPrompt: event.target.value })}
          />
        </Row>
      </Popover.Content>
    </Popover.Root>
  );
}
