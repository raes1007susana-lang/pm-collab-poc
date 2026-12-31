import { Suspense } from 'react';
import { CuteLoadingScreen } from '@/components/CuteLoadingScreen';
import { ProjectPlanner } from '@/components/ProjectPlanner';

export default function NewProjectPlanPage() {
  return (
    <Suspense
      fallback={
        <CuteLoadingScreen
          title="正在準備專案規劃小幫手..."
          subtitle="馬上就能一起拆解階段、里程碑與時程"
        />
      }
    >
      <ProjectPlanner projectId={null} />
    </Suspense>
  );
}
