import { Suspense } from 'react';
import { ProjectPlanner } from '@/components/ProjectPlanner';

export default async function EditProjectPlanPage(context: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await context.params;
  return (
    <Suspense
      fallback={
        <div className="lst">
          <p style={{ color: 'var(--ink3)' }}>載入專案規劃...</p>
        </div>
      }
    >
      <ProjectPlanner projectId={projectId} />
    </Suspense>
  );
}
