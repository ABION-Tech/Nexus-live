import { useEffect, useState } from 'react';
import { Button, Card, ErrorState, LoadingState } from '../../components/ui';
import { apiClient } from '../../services/apiClient';

type Preview = {
  link_intent_id: string;
  workspace_name: string;
  return_url: string;
  expires_at: string;
};

type Approval = {
  link_id: string;
  status: 'confirmed';
  return_url: string;
};

export function ConnectOrbit() {
  const [intent] = useState(() => {
    const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    return { id: params.get('intent') || '', request: params.get('request') || '' };
  });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [approving, setApproving] = useState(false);

  useEffect(() => {
    // The one-time Orbit proof arrives in the URL fragment so it is not
    // sent to the web server. Remove it from browser history immediately.
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    let alive = true;
    if (!intent.id || !intent.request) {
      setError('This Orbit connection link is incomplete or has already been used.');
      setLoading(false);
      return () => { alive = false; };
    }
    apiClient.post<Preview>(`/integrations/orbit/link-intents/${intent.id}/preview`, { request: intent.request })
      .then((result) => { if (alive) setPreview(result); })
      .catch((err: unknown) => { if (alive) setError(err instanceof Error ? err.message : 'Could not verify the Orbit request.'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [intent.id, intent.request]);

  async function approve() {
    setApproving(true);
    setError('');
    try {
      const result = await apiClient.post<Approval>(`/integrations/orbit/link-intents/${intent.id}/approve`, { request: intent.request });
      window.location.assign(result.return_url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The Orbit account could not be linked.');
      setApproving(false);
    }
  }

  if (loading) return <LoadingState label="Verifying Orbit connection request…" />;
  if (error && !preview) return <ErrorState title="Orbit connection unavailable" description={error} />;
  if (!preview) return <ErrorState title="Orbit connection unavailable" description="This connection request could not be verified." />;

  return (
    <div className="nx-page nx-page--narrow nx-view-enter" style={{ maxWidth: 620 }}>
      <div>
        <h2>Connect Orbit to your Nexus account</h2>
        <p style={{ color: 'var(--text-dim)', fontSize: 13, marginTop: 4 }}>
          Review the workspace before linking. This connects your personal identities only; it does not connect or merge organisations.
        </p>
      </div>
      <Card style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div>
          <div style={{ color: 'var(--text-dim)', fontSize: 12 }}>Orbit workspace</div>
          <div style={{ fontSize: 18, fontWeight: 650 }}>{preview.workspace_name}</div>
        </div>
        <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
          <div style={{ color: 'var(--text-dim)', fontSize: 12 }}>Request expires</div>
          <div>{new Date(preview.expires_at).toLocaleString()}</div>
        </div>
        <p style={{ color: 'var(--text-dim)', fontSize: 13, margin: 0 }}>
          By continuing, you confirm that you control this Nexus account and intend to link it to the Orbit account that started this request. Orbit remains independently usable if you later disconnect.
        </p>
        {error && <p role="alert" style={{ color: 'var(--danger)', fontSize: 13, margin: 0 }}>{error}</p>}
        <div className="nx-row" style={{ flexWrap: 'wrap' }}>
          <Button onClick={approve} disabled={approving}>
            {approving ? 'Connecting…' : 'Approve connection'}
          </Button>
          <Button variant="secondary" onClick={() => window.location.assign('/dashboard')} disabled={approving}>
            Cancel
          </Button>
        </div>
      </Card>
    </div>
  );
}
