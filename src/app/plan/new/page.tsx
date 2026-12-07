import { Suspense } from 'react';
import { ProjectPlanner } from '@/components/ProjectPlanner';

export default function NewProjectPlanPage() {
  return (
    <Suspense
      fallback={
        <div className="lst">
          <p style={{ color: 'var(--ink3)' }}>載入專案規劃...</p>
        </div>
      }
    >
      <ProjectPlanner projectId={null} />
    </Suspense>
  );
}
