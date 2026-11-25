import type { ProjectAttachmentManager } from '@core/features/projects/api/node/project-attachment-manager';

/**
 * Resolves the URL of a project's base remote (the remote PRs are opened
 * against). Null when the project is not attached or has no matching remote.
 */
export async function resolveProjectRepositoryUrl(
  projects: Pick<ProjectAttachmentManager, 'requireAttached'>,
  projectId: string
): Promise<string | null> {
  const attached = projects.requireAttached(projectId);
  if (!attached.success) return null;
  const project = attached.data;
  const remoteName = await project.gitRepository.getBaseRemote().catch(() => undefined);
  if (!remoteName) return null;
  const remotes = await project.git.repository.model
    .state(project.repository, 'remotes')
    .snapshot()
    .then((snapshot) => snapshot.data.remotes)
    .catch(() => []);
  return remotes.find((remote) => remote.name === remoteName)?.url ?? null;
}
