import { redirect } from 'next/navigation';
import { DashboardProvider } from '@/components/layout/DashboardContext';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { getCurrentUser } from '@/lib/security/auth';

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/login');
  }

  return (
    <DashboardProvider initialUser={user}>
      <DashboardShell>{children}</DashboardShell>
    </DashboardProvider>
  );
}
