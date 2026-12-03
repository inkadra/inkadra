import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import { useProjects } from './AppLayout.tsx';

/**
 * The guided setup page is gone (in-app report 34): a saved /onboarding link opens New project
 * over the Projects page. The tips are in the empty Home and Projects, the instance checklist
 * in Settings.
 */
export function Onboarding() {
  const navigate = useNavigate();
  const { openNewProject } = useProjects();
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on arrival.
  useEffect(() => {
    navigate('/projects', { replace: true });
    openNewProject();
  }, []);
  return null;
}
