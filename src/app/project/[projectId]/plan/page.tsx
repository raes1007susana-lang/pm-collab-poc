import { Suspense } from 'react';
import { CuteLoadingScreen } from '@/components/CuteLoadingScreen';
import { ProjectPlanner } from '@/components/ProjectPlanner';

export default async function EditProjectPlanPage(context: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await context.params;
  return (
    <Suspense
      fallback={
        <CuteLoadingScreen
          title="載入專案規劃中..."
          subtitle="正在整理階段、里程碑與時間軸"
        />
      }
    >
      <ProjectPlanner projectId={projectId} />
    </Suspense>
  );
}
