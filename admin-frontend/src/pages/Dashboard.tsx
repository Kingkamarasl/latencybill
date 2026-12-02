import { useMe } from '../components/Layout';

export default function Dashboard() {
  const { me } = useMe();
  return (
    <>
      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Platform Admin — Stage 1</h2>
        <p className="muted">
          Staff access and RBAC are live. Command center KPIs, Tenant 360, finance,
          fleet and the remaining modules arrive in later stages.
        </p>
        <p>
          Signed in as <strong>{me?.staff.full_name}</strong> ({me?.staff.email}) —{' '}
          {me?.roles.map((r) => <span key={r.id} className="badge">{r.name}</span>)}
        </p>
        <p className="muted">{me?.permissions.length} permissions granted.</p>
      </div>
    </>
  );
}
