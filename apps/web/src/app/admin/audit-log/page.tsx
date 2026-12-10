import type { Metadata } from 'next';
import { AuditLogView } from '@/components/admin/AuditLogView';
import { localizedTitle } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return localizedTitle('auditLog');
}

export default function AuditLogPage() {
  return <AuditLogView />;
}
