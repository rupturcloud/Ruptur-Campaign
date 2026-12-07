import { isWhatsAppCdnValid } from '../utils/cdnUtils';
import { useTenant } from '../contexts/TenantContext';
import { useState, useEffect } from 'react';
import toast from 'react-hot-toast';
import { Header } from '../components/Header';
import { Portal } from '../components/Portal';
import { CampaignDynoModal } from '../components/CampaignDynoModal';
import { UazapiConfig } from '../components/flow-nodes/UazapiConfig';
import { UazapiPhonePreview } from '../components/flow-nodes/UazapiPhonePreview';

type MessageContent =
  | { text: string }
  | { url: string; caption?: string }
  | { url: string; fileName?: string }
  | { sequence: Array<{ type: string; content: any }> };

interface Campaign {
  id: string;
  nome: string;
  targetTags: string[];
  sessionNames: string[];
  sessionName: string;
  messageType: string;
  messageContent: MessageContent;
  randomDelay: number;
  startImmediately: boolean;
  scheduledFor: string | null;
  status: string;
  totalContacts: number;
  sentCount: number;
  failedCount: number;
  startedAt: string | null;
  completedAt: string | null;
  createdBy: string | null;
  createdByName: string | null;
  manualPhones?: string;
  criadoEm: string;
  session: {
    name: string;
    displayName?: string;
    status: string;
    mePushName: string | null;
    meId?: string | null;
    meJid?: string | null;
    profilePicUrl?: string | null;
    provider?: string;
  };
  _count: {
    messages: number;
  };
}

interface WhatsAppSession {
  name: string; // Nome real usado na API
  displayName?: string; // Nome exibido ao usuário
  mePushName: string | null;
  meId: string | null;
  meJid?: string | null;
  profilePicUrl?: string | null;
  provider?: string;
  status?: string;
  maturity?: {
    phase: 'COLD' | 'WARMING' | 'WARM' | 'MATURE';
    score: number;
    label: string;
    maxDailyCap: number;
    minDelaySeconds: number;
    maxDelaySeconds: number;
    recommendedDelaySeconds: number;
  };
  capacity?: {
    cap: number;
    used24h: number;
    reserved: number;
    available: number;
    buffer: number;
  };
  dispatch?: {
    isLocked: boolean;
    campaignId: string | null;
    inCooldown: boolean;
    cooldownRemainingMinutes: number;
    status: 'READY' | 'DISPATCHING' | 'COOLDOWN' | 'RESTRICTED';
  };
  healthScore?: number;
}

function formatSessionPhone(session?: Partial<WhatsAppSession> | null, fallbackName?: string): string {
  const raw = session?.meId || session?.meJid || '';
  const cleaned = String(raw).split('@')[0].split(':')[0].replace(/\D/g, '');
  let digits = cleaned;
  if (!digits || digits.length < 8) {
    const candidate = String(session?.displayName || session?.name || fallbackName || '');
    const m = candidate.match(/^(\d{10,15})/);
    if (m) digits = m[1];
  }
  if (!digits || digits.length < 8) return '';
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
    const ddd = digits.slice(2, 4);
    const rest = digits.slice(4);
    const p1 = rest.length === 9 ? rest.slice(0, 5) : rest.slice(0, 4);
    const p2 = rest.length === 9 ? rest.slice(5) : rest.slice(4);
    return `+55 (${ddd}) ${p1}-${p2}`;
  }
  return `+${digits}`;
}

function CircularProgress({
  percent,
  failedPercent = 0,
  size = 42,
  strokeWidth = 4,
  status = 'PENDING'
}: {
  percent: number;
  failedPercent?: number;
  size?: number;
  strokeWidth?: number;
  status?: string;
}) {
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

  // Comprimentos dos arcos para enviados e falhas
  const validPercent = Math.min(100, Math.max(0, percent));
  const validFailedPercent = Math.min(100 - validPercent, Math.max(0, failedPercent));

  const strokeDashoffsetSent = circumference - (validPercent / 100) * circumference;
  const strokeDashoffsetFailed = circumference - (validFailedPercent / 100) * circumference;

  const colorClass =
    status === 'COMPLETED'
      ? 'text-emerald-500'
      : status === 'RUNNING'
      ? 'text-blue-600'
      : status === 'PAUSED'
      ? 'text-amber-500'
      : status === 'FAILED'
      ? 'text-red-500'
      : 'text-indigo-500';

  return (
    <div className="relative inline-flex items-center justify-center flex-shrink-0" style={{ width: size, height: size }}>
      <svg className="w-full h-full transform -rotate-90" viewBox={`0 0 ${size} ${size}`}>
        {/* Fundo do círculo */}
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke="currentColor"
          strokeWidth={strokeWidth}
          className="text-gray-200"
          fill="transparent"
        />
        {/* Arco de enviados (verde / azul / status) */}
        {validPercent > 0 && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            stroke="currentColor"
            strokeWidth={strokeWidth}
            strokeDasharray={circumference}
            strokeDashoffset={strokeDashoffsetSent}
            strokeLinecap="round"
            className={`${colorClass} transition-all duration-500 ease-out`}
            fill="transparent"
          />
        )}
        {/* Arco de falhas (vermelho), posicionado após os enviados */}
        {validFailedPercent > 0 && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            stroke="currentColor"
            strokeWidth={strokeWidth}
            strokeDasharray={circumference}
            strokeDashoffset={strokeDashoffsetFailed}
            strokeLinecap="round"
            style={{
              transformOrigin: 'center',
              transform: `rotate(${(validPercent / 100) * 360}deg)`
            }}
            className="text-red-500 transition-all duration-500 ease-out"
            fill="transparent"
          />
        )}
      </svg>
      <span className="absolute text-[10px] font-bold text-gray-800 tracking-tighter">
        {validPercent}%
      </span>
    </div>
  );
}

function SessionAvatar({
  session,
  size = 'md'
}: {
  session?: Partial<WhatsAppSession> | null;
  size?: 'sm' | 'md';
}) {
  const [imgError, setImgError] = useState(false);
  const rawPic = session?.profilePicUrl || '';
  const picUrl = isWhatsAppCdnValid(rawPic) ? rawPic : '';
  const label = (session?.mePushName || session?.displayName || session?.name || 'WA').trim();
  const initials = label.replace(/[^a-zA-Z0-9]/g, '').slice(0, 2).toUpperCase() || 'WA';
  const dim = size === 'sm' ? 'w-6 h-6 text-[10px]' : 'w-10 h-10 text-xs';

  return (
    <div className="relative flex-shrink-0">
      {picUrl && !imgError ? (
        <img
          src={picUrl}
          alt={label}
          onError={() => setImgError(true)}
          className={`${dim} rounded-full object-cover border border-emerald-400 bg-gray-100 shadow-sm`}
        />
      ) : (
        <div
          className={`${dim} rounded-full bg-gradient-to-br from-emerald-500 to-teal-700 text-white font-bold flex items-center justify-center border border-white shadow-sm`}
        >
          {initials}
        </div>
      )}
      {size === 'md' && (
        <span className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-green-500 border-2 border-white" title="Ativa" />
      )}
    </div>
  );
}

interface ContactTag {
  id: string;
  nome: string;
  contactCount?: number;
}

function compositionForPreview(item: { type: string; content: any } | undefined) {
  if (!item || item.type === 'wait') return { type: 'text', text: 'Adicione uma mensagem para ver a prévia.' };
  if (item.type === 'uazapi') return item.content?.composition || item.content || { type: 'text', text: '' };
  if (['image', 'video', 'audio', 'document'].includes(item.type)) {
    return {
      type: item.type,
      headerText: item.content?.headerText || '',
      file: item.content?.url || '',
      text: item.content?.caption || '',
      docName: item.content?.fileName || '',
    };
  }
  return {
    type: 'text',
    headerText: item.content?.headerText || '',
    text: item.content?.text || item.content?.caption || `Mensagem ${item.type}`,
  };
}

function technicalPreview(item: { type: string; content: any }) {
  const composition = item.type === 'uazapi' ? (item.content?.composition || item.content || {}) : item.content || {};
  const kind = item.type === 'uazapi' ? composition.type : item.type;
  const route = ['button', 'list', 'poll'].includes(kind) ? '/send/menu' : kind === 'carousel' ? '/send/carousel' : ['image', 'video', 'audio', 'document'].includes(kind) ? '/send/media' : '/send/text';
  return { label: kind || 'texto', route, delay: composition.delay || 0 };
}

function numberedSequencePreview(sequence: Array<{ type: string; content: any }>) {
  let messageNumber = 0;
  return sequence.map((item, index) => ({
    item,
    index,
    messageNumber: item.type === 'wait' ? undefined : ++messageNumber,
  }));
}

export function CampaignsPage() {
  const { selectedTenantId } = useTenant();
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingCampaignId, setEditingCampaignId] = useState<string | null>(null);
  const [showReportModal, setShowReportModal] = useState(false);
  const [reportData, setReportData] = useState<any>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [currentReportCampaignId, setCurrentReportCampaignId] = useState<string | null>(null);
  const [dynoCampaignId, setDynoCampaignId] = useState<string | null>(null);
  const [showDynoModal, setShowDynoModal] = useState(false);

  const handleOpenDyno = (campaignId: string) => {
    setDynoCampaignId(campaignId);
    setShowDynoModal(true);
  };
  const [reportCurrentPage, setReportCurrentPage] = useState(1);
  const [reportItemsPerPage] = useState(8);
  const [campaignsCurrentPage, setCampaignsCurrentPage] = useState(1);
  const [campaignsPerPage] = useState(10);
  const [contactTags, setContactTags] = useState<ContactTag[]>([]);
  const [whatsappSessions, setWhatsappSessions] = useState<WhatsAppSession[]>([]);
  const [uploadingFiles, setUploadingFiles] = useState<{ [key: number]: boolean }>({});
  const [fileInfos, setFileInfos] = useState<{ [key: number]: { name: string, size: number, type: string } }>({});
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
  const [draggedTagIndex, setDraggedTagIndex] = useState<number | null>(null);
  const [dragOverTagIndex, setDragOverTagIndex] = useState<number | null>(null);
  const [sessionSearch, setSessionSearch] = useState('');
  const [sessionFilterTab, setSessionFilterTab] = useState<'all' | 'selected' | 'unselected'>('all');
  const [riskAcknowledged, setRiskAcknowledged] = useState(false);

  // Form states
  const [formData, setFormData] = useState({
    nome: '',
    targetTags: [] as string[],
    manualPhones: '',
    sessionNames: [] as string[],
    sessionName: '',
    messageType: 'sequence',
    messageContent: { sequence: [{ type: 'uazapi', content: { composition: { type: 'text', text: '' } } }] as Array<{ type: string; content: any }> } as MessageContent,
    randomDelay: 30,
    sendMode: 'immediate' as 'immediate' | 'scheduled' | 'draft',
    startImmediately: true,
    scheduledFor: ''
  });

  useEffect(() => {
    loadCampaigns();
    loadContactTags();
    loadWhatsAppSessions();
    const groupLeads = localStorage.getItem('ruptur_campaign_group_leads');
    const groupCategory = localStorage.getItem('ruptur_campaign_group_category');
    const groupListName = localStorage.getItem('ruptur_campaign_group_name');
    if (groupLeads || groupCategory) {
      setFormData(prev => ({
        ...prev,
        nome: groupListName ? `Disparo · ${groupListName}` : prev.nome,
        targetTags: groupCategory ? [groupCategory] : prev.targetTags,
        manualPhones: groupCategory ? prev.manualPhones : (groupLeads || '')
      }));
      localStorage.removeItem('ruptur_campaign_group_leads');
      localStorage.removeItem('ruptur_campaign_group_category');
      localStorage.removeItem('ruptur_campaign_group_name');
      setShowCreateModal(true);
      toast.success('Lista de grupos carregada e pronta para disparo!');
    }
  }, [selectedTenantId]);

  // Helper para fazer requisições autenticadas
  const authenticatedFetch = async (url: string, options: RequestInit = {}) => {
    const token = localStorage.getItem('auth_token');
    const savedTenantId = selectedTenantId || localStorage.getItem('selected_tenant_id') || localStorage.getItem('superadmin_selected_tenant');
    const headers: HeadersInit = {
      'Content-Type': 'application/json',
      ...options.headers,
    };

    if (token) {
      (headers as Record<string, string>).Authorization = `Bearer ${token}`;
    }

    if (savedTenantId) {
      (headers as Record<string, string>)['X-Tenant-Id'] = savedTenantId;
    }

    return fetch(url, {
      ...options,
      headers,
    });
  };

  const [isRefreshing, setIsRefreshing] = useState(false);

  const loadCampaigns = async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      else setIsRefreshing(true);
      const response = await authenticatedFetch('/api/campaigns');
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data = await response.json();
      setCampaigns(data.campaigns || []);
    } catch (error) {
      console.error('Erro ao carregar campanhas:', error);
      if (!silent) toast.error('Erro ao carregar campanhas');
    } finally {
      if (!silent) setLoading(false);
      setIsRefreshing(false);
    }
  };

  // Polling em tempo real: a cada 3s quando houver campanha em execução (RUNNING ou PENDING), ou a cada 10s caso contrário
  useEffect(() => {
    const hasActiveCampaign = campaigns.some(c => c.status === 'RUNNING' || c.status === 'PENDING');
    const intervalMs = hasActiveCampaign ? 3000 : 10000;
    const timer = setInterval(() => {
      // Atualiza de forma silenciosa sem flicker na tela
      loadCampaigns(true);
    }, intervalMs);
    return () => clearInterval(timer);
  }, [campaigns]);

  const loadContactTags = async () => {
    try {
      const response = await authenticatedFetch('/api/campaigns/tags');
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const tags = await response.json();
      setContactTags(tags);
    } catch (error) {
      console.error('Erro ao carregar tags:', error);
    }
  };

  const loadWhatsAppSessions = async () => {
    try {
      const response = await authenticatedFetch('/api/campaigns/sessions');
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const sessions = await response.json();
      setWhatsappSessions(sessions);
    } catch (error) {
      console.error('Erro ao carregar sessões:', error);
    }
  };

  const handleTagToggle = (tag: string) => {
    setFormData(prev => ({
      ...prev,
      targetTags: prev.targetTags.includes(tag)
        ? prev.targetTags.filter(t => t !== tag)
        : [...prev.targetTags, tag]
    }));
  };

  const handleSessionToggle = (sessionName: string) => {
    setFormData(prev => ({
      ...prev,
      sessionNames: prev.sessionNames.includes(sessionName)
        ? prev.sessionNames.filter(s => s !== sessionName)
        : [...prev.sessionNames, sessionName]
    }));
  };

  const handleSelectAllTags = () => {
    setFormData(prev => ({
      ...prev,
      targetTags: prev.targetTags.length === contactTags.length
        ? []
        : [...prev.targetTags, ...contactTags.map(tag => tag.id).filter(id => !prev.targetTags.includes(id))]
    }));
  };

  // Reordenação (prioridade de envio) das listas selecionadas
  const moveTag = (from: number, to: number) => {
    setFormData(prev => {
      if (from === to || from < 0 || to < 0 || from >= prev.targetTags.length || to >= prev.targetTags.length) return prev;
      const next = [...prev.targetTags];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return { ...prev, targetTags: next };
    });
  };

  const handleTagDragStart = (e: React.DragEvent, index: number) => {
    setDraggedTagIndex(index);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(index));
  };

  const handleTagDragOver = (e: React.DragEvent, index: number) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dragOverTagIndex !== index) setDragOverTagIndex(index);
  };

  const handleTagDrop = (e: React.DragEvent, index: number) => {
    e.preventDefault();
    const from = draggedTagIndex ?? Number(e.dataTransfer.getData('text/plain'));
    if (!Number.isNaN(from)) moveTag(from, index);
    setDraggedTagIndex(null);
    setDragOverTagIndex(null);
  };

  const handleTagDragEnd = () => {
    setDraggedTagIndex(null);
    setDragOverTagIndex(null);
  };

  const handleSelectAllSessions = () => {
    setFormData(prev => ({
      ...prev,
      sessionNames: prev.sessionNames.length === whatsappSessions.length
        ? []
        : whatsappSessions.map(session => session.name)
    }));
  };

  const handleCreateCampaign = async (e: React.FormEvent, resetFromScratch = false) => {
    e.preventDefault();

    if (formData.sendMode !== 'draft' && !editingCampaignId && formData.targetTags.length === 0 && !formData.manualPhones.trim()) {
      toast.error('Selecione uma categoria ou informe números manualmente');
      return;
    }

    if (formData.sendMode !== 'draft' && formData.sessionNames.length === 0) {
      toast.error('Selecione pelo menos uma conexão WhatsApp');
      return;
    }

    if (formData.sendMode !== 'draft' && capacityDeficit > 0 && !riskAcknowledged) {
      toast.error('Confirmação necessária: marque o duplo check abaixo para autorizar o disparo com volume superior à capacidade diária recomendada.');
      return;
    }

    if (!formData.nome.trim()) {
      toast.error('Informe o nome da campanha');
      return;
    }

    if (formData.sendMode !== 'draft' && (!('sequence' in formData.messageContent) || formData.messageContent.sequence.length === 0)) {
      toast.error('Adicione pelo menos uma mensagem à campanha');
      return;
    }

    try {
      const sequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];

      let finalMessageType = 'text';
      let finalMessageContent: any = '';

      if (sequence.length > 1) {
        finalMessageType = 'sequence';
        finalMessageContent = { sequence };
      } else if (sequence.length === 1) {
        finalMessageType = sequence[0].type;
        finalMessageContent = sequence[0].content;
      }

      let finalStatus = 'RUNNING';
      let startImmediately = true;
      let scheduledForISO: string | null = null;

      if (formData.sendMode === 'draft') {
        finalStatus = 'DRAFT';
        startImmediately = false;
        scheduledForISO = null;
      } else if (formData.sendMode === 'scheduled') {
        finalStatus = 'PENDING';
        startImmediately = false;
        if (!formData.scheduledFor) {
          toast.error('Informe a data e hora do agendamento');
          return;
        }
        const localDate = new Date(formData.scheduledFor);
        scheduledForISO = localDate.toISOString();
      } else {
        finalStatus = 'RUNNING';
        startImmediately = true;
        scheduledForISO = null;
      }

      const campaignData = {
        ...formData,
        status: resetFromScratch ? 'RUNNING' : finalStatus,
        startImmediately: resetFromScratch ? true : startImmediately,
        scheduledFor: resetFromScratch ? null : scheduledForISO,
        messageType: finalMessageType,
        messageContent: finalMessageContent,
        ...(resetFromScratch ? { resetFromScratch: true, sendMode: 'immediate' } : {})
      };

      const response = await authenticatedFetch(editingCampaignId ? `/api/campaigns/${editingCampaignId}` : '/api/campaigns', {
        method: editingCampaignId ? 'PUT' : 'POST',
        body: JSON.stringify(campaignData)
      });

      if (!response.ok) {
        const errorData = await response.json();
        if (errorData.errors && errorData.errors.length > 0) {
          const validationErrors = errorData.errors.map((err: any) => err.msg).join(', ');
          throw new Error(validationErrors);
        } else if (errorData.error || errorData.message) {
          throw new Error(errorData.error || errorData.message);
        } else {
          throw new Error(`HTTP ${response.status}`);
        }
      }

      toast.success(
        resetFromScratch
          ? 'Campanha salva e iniciada do zero com sucesso!'
          : editingCampaignId
            ? 'Campanha atualizada com sucesso!'
            : 'Campanha criada com sucesso!'
      );
      setShowCreateModal(false);
      setEditingCampaignId(null);
      resetForm();
      loadCampaigns();
    } catch (error) {
      console.error('Erro ao criar campanha:', error);
      toast.error(error instanceof Error ? error.message : 'Erro ao criar campanha');
    }
  };

  const resetForm = () => {
    setFormData({
      nome: '',
      targetTags: [],
      manualPhones: '',
      sessionNames: [],
      sessionName: '',
      messageType: 'sequence',
      messageContent: { sequence: [{ type: 'uazapi', content: { composition: { type: 'text', text: '' } } }] },
      randomDelay: 30,
      sendMode: 'immediate',
      startImmediately: true,
      scheduledFor: ''
    });
    setUploadingFiles({});
    setFileInfos({});
    setDraggedIndex(null);
    setRiskAcknowledged(false);
  };

  const handleEditCampaign = (campaign: Campaign) => {
    const content: any = campaign.messageContent;
    const sequence = campaign.messageType === 'sequence' ? (content.sequence || []) : [{ type: campaign.messageType, content }];
    
    let sendMode: 'immediate' | 'scheduled' | 'draft' = 'immediate';
    if (campaign.status === 'DRAFT') {
      sendMode = 'draft';
    } else if (campaign.scheduledFor && !campaign.startImmediately) {
      sendMode = 'scheduled';
    } else {
      sendMode = 'immediate';
    }

    setFormData({
      nome: campaign.nome,
      targetTags: campaign.targetTags || [],
      manualPhones: (campaign.manualPhones || '').replace(/\\r\\n|\\n|\\r|\r\n|\r/g, '\n'),
      sessionNames: campaign.sessionNames || [],
      sessionName: campaign.sessionName || '',
      messageType: 'sequence',
      messageContent: { sequence },
      randomDelay: campaign.randomDelay,
      sendMode,
      startImmediately: sendMode === 'immediate',
      scheduledFor: campaign.scheduledFor ? campaign.scheduledFor.slice(0, 16) : ''
    });
    setEditingCampaignId(campaign.id);
    setRiskAcknowledged(false);
    setShowCreateModal(true);
  };

  const handleDuplicateCampaign = async (campaign: Campaign) => {
    try {
      const duplicatedName = `${campaign.nome} (Cópia)`;
      let response = await authenticatedFetch(`/api/campaigns/${campaign.id}/duplicate`, {
        method: 'POST',
        body: JSON.stringify({ nome: duplicatedName })
      });

      if (response.status === 404 || response.status === 405) {
        const content: any = campaign.messageContent;
        const sequence = campaign.messageType === 'sequence' ? (content?.sequence || []) : [{ type: campaign.messageType, content }];
        response = await authenticatedFetch('/api/campaigns', {
          method: 'POST',
          body: JSON.stringify({
            nome: duplicatedName,
            targetTags: campaign.targetTags || [],
            manualPhones: (campaign.manualPhones || '').replace(/\\r\\n|\\n|\\r|\r\n|\r/g, '\n'),
            sessionNames: campaign.sessionNames || [],
            sessionName: campaign.sessionName || '',
            messageType: sequence.length > 1 ? 'sequence' : (sequence[0]?.type || campaign.messageType || 'text'),
            messageContent: sequence.length > 1 ? { sequence } : (sequence[0]?.content ?? campaign.messageContent),
            randomDelay: campaign.randomDelay || 30,
            sendMode: 'draft',
            status: 'DRAFT',
            startImmediately: false,
            scheduledFor: null
          })
        });
      }

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || errorData.message || `HTTP ${response.status}`);
      }

      toast.success(`Campanha "${campaign.nome}" duplicada como rascunho!`);
      loadCampaigns();
    } catch (error) {
      console.error('Erro ao duplicar campanha:', error);
      toast.error(error instanceof Error ? error.message : 'Erro ao duplicar campanha');
    }
  };

  const _noopAfterDuplicate = () => {
    setShowCreateModal(true);
  };

  const handleDragStart = (index: number) => {
    setDraggedIndex(index);
  };

  const handleDragOver = (e: React.DragEvent, index: number) => {
    e.preventDefault();
  };

  const handleDrop = (e: React.DragEvent, dropIndex: number) => {
    e.preventDefault();

    if (draggedIndex === null || draggedIndex === dropIndex) {
      setDraggedIndex(null);
      return;
    }

    const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
    const newSequence = [...currentSequence];
    const [draggedItem] = newSequence.splice(draggedIndex, 1);
    newSequence.splice(dropIndex, 0, draggedItem);

    setFormData(prev => ({
      ...prev,
      messageContent: { sequence: newSequence }
    }));
    setDraggedIndex(null);
  };

  const handleDragEnd = () => {
    setDraggedIndex(null);
  };

  const handleFileUpload = async (file: File, messageIndex: number, variationIndex?: number) => {
    const uploadKey = variationIndex !== undefined ? `${messageIndex}-${variationIndex}` : messageIndex.toString();
    setUploadingFiles(prev => ({ ...prev, [uploadKey]: true }));

    try {
      const uploadFormData = new FormData();
      uploadFormData.append('file', file);

      const token = localStorage.getItem('auth_token');
      const headers: HeadersInit = {};

      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }

      const response = await fetch('/api/media/upload', {
        method: 'POST',
        body: uploadFormData,
        headers
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || 'Erro ao fazer upload do arquivo');
      }

      const data = await response.json();

      // Armazenar informações do arquivo
      if (variationIndex !== undefined) {
        setFileInfos(prev => ({
          ...prev,
          [`${messageIndex}-${variationIndex}`]: {
            name: data.originalName,
            size: data.size,
            type: data.mimetype
          }
        }));
      } else {
        setFileInfos(prev => ({
          ...prev,
          [messageIndex]: {
            name: data.originalName,
            size: data.size,
            type: data.mimetype
          }
        }));
      }

      const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];

      if (variationIndex !== undefined) {
        // Upload para variação
        const newSequence = currentSequence.map((seqItem, i) => {
          if (i === messageIndex) {
            const mediaVariations = [...(seqItem.content.mediaVariations || [])];
            // Garantir que o array tenha o tamanho necessário
            while (mediaVariations.length <= variationIndex) {
              mediaVariations.push({ url: '', caption: '', fileName: '' });
            }
            mediaVariations[variationIndex] = {
              ...mediaVariations[variationIndex],
              url: data.fileUrl,
              fileName: data.originalName
            };
            return {
              ...seqItem,
              content: { ...seqItem.content, mediaVariations }
            };
          }
          return seqItem;
        });

        setFormData(prev => ({
          ...prev,
          messageContent: { sequence: newSequence }
        }));
      } else {
        // Upload para modo single
        const newSequence = currentSequence.map((seqItem, i) =>
          i === messageIndex ? {
            ...seqItem,
            content: { ...seqItem.content, url: data.fileUrl }
          } : seqItem
        );

        setFormData(prev => ({
          ...prev,
          messageContent: { sequence: newSequence }
        }));
      }

      toast.success('Arquivo carregado com sucesso!');
    } catch (error) {
      console.error('Erro ao fazer upload:', error);
      toast.error(error instanceof Error ? error.message : 'Erro ao fazer upload do arquivo');
    } finally {
      setUploadingFiles(prev => ({ ...prev, [uploadKey]: false }));
    }
  };

  const handleRemoveFile = (messageIndex: number) => {
    const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
    const newSequence = currentSequence.map((seqItem, i) =>
      i === messageIndex ? {
        ...seqItem,
        content: { ...seqItem.content, url: '' }
      } : seqItem
    );

    setFormData(prev => ({
      ...prev,
      messageContent: { sequence: newSequence }
    }));

    setFileInfos(prev => {
      const updated = { ...prev };
      delete updated[messageIndex];
      return updated;
    });

    toast.success('Arquivo removido');
  };

  const formatFileSize = (bytes: number) => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  const getFileIcon = (type: string) => {
    if (type.startsWith('image/')) return '🖼️';
    if (type.startsWith('video/')) return '🎥';
    if (type.startsWith('audio/')) return '🎵';
    return '📄';
  };

  const handleToggleCampaign = async (campaignId: string, action: 'pause' | 'resume' | 'restart') => {
    if (action === 'restart') {
      const confirmed = window.confirm(
        'Deseja iniciar os disparos desta campanha DO ZERO?\n\nTodos os contatos selecionados (manuais + listas) serão sincronizados, reenfileirados e enviados desde o início.'
      );
      if (!confirmed) return;
    }

    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/toggle`, {
        method: 'PATCH',
        body: JSON.stringify({ action })
      });

      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(errData.error || `HTTP ${response.status}`);
      }

      const successMessage =
        action === 'pause'
          ? 'Campanha pausada com sucesso!'
          : action === 'restart'
            ? 'Campanha iniciada do zero com sucesso!'
            : 'Campanha retomada com sucesso!';
      toast.success(successMessage);
      loadCampaigns();
    } catch (error) {
      console.error('Erro ao alterar status da campanha:', error);
      toast.error(error instanceof Error ? error.message : 'Erro ao alterar status da campanha');
    }
  };

  const handleDeleteCampaign = async (campaignId: string) => {
    if (!confirm('Tem certeza que deseja excluir esta campanha?')) {
      return;
    }

    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}`, {
        method: 'DELETE'
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      toast.success('Campanha excluída com sucesso!');
      loadCampaigns();
    } catch (error) {
      console.error('Erro ao excluir campanha:', error);
      toast.error('Erro ao excluir campanha');
    }
  };

  const handleViewReport = async (campaignId: string) => {
    setCurrentReportCampaignId(campaignId);
    setReportCurrentPage(1);
    setReportLoading(true);
    setShowReportModal(true);

    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/report`);

      if (response.ok) {
        const data = await response.json();
        setReportData(data);
      } else {
        const errorData = await response.json();
        toast.error(errorData.error || 'Erro ao carregar relatório');
        setShowReportModal(false);
      }
    } catch (error) {
      console.error('Erro ao buscar relatório:', error);
      toast.error('Erro ao carregar relatório');
      setShowReportModal(false);
    } finally {
      setReportLoading(false);
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'DRAFT':
        return 'bg-purple-100 text-purple-800 border border-purple-200';
      case 'PENDING':
        return 'bg-gray-100 text-gray-800';
      case 'RUNNING':
        return 'bg-blue-100 text-blue-800';
      case 'COMPLETED':
        return 'bg-green-100 text-green-800';
      case 'PAUSED':
        return 'bg-yellow-100 text-yellow-800';
      case 'FAILED':
        return 'bg-red-100 text-red-800';
      default:
        return 'bg-gray-100 text-gray-800';
    }
  };

  const getStatusText = (status: string) => {
    switch (status) {
      case 'DRAFT':
        return 'Rascunho';
      case 'PENDING':
        return 'Aguardando';
      case 'RUNNING':
        return 'Executando';
      case 'COMPLETED':
        return 'Concluída';
      case 'PAUSED':
        return 'Pausada';
      case 'FAILED':
        return 'Falha';
      default:
        return status;
    }
  };

  const handleRefreshReport = async () => {
    if (!currentReportCampaignId) return;

    setReportLoading(true);
    try {
      const response = await authenticatedFetch(`/api/campaigns/${currentReportCampaignId}/report`);

      if (response.ok) {
        const data = await response.json();
        setReportData(data);
      } else {
        const errorData = await response.json();
        toast.error(errorData.error || 'Erro ao carregar relatório');
      }
    } catch (error) {
      console.error('Erro ao buscar relatório:', error);
      toast.error('Erro ao carregar relatório');
    } finally {
      setReportLoading(false);
    }
  };

  const handleDownloadReport = async () => {
    if (!currentReportCampaignId || !reportData) return;

    try {
      const response = await authenticatedFetch(`/api/campaigns/${currentReportCampaignId}/report/download`);

      if (response.ok) {
        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.style.display = 'none';
        a.href = url;
        a.download = `relatorio-campanha-${reportData.campaign.nome}.xlsx`;
        document.body.appendChild(a);
        a.click();
        window.URL.revokeObjectURL(url);
        document.body.removeChild(a);
        toast.success('Relatório baixado com sucesso!');
      } else {
        const errorData = await response.json();
        toast.error(errorData.error || 'Erro ao baixar relatório');
      }
    } catch (error) {
      console.error('Erro ao baixar relatório:', error);
      toast.error('Erro ao baixar relatório');
    }
  };

  const getErrorIcon = (errorMessage: string) => {
    if (!errorMessage || errorMessage === 'N/A') return null;

    const error = errorMessage.toLowerCase();

    if (error.includes('network') || error.includes('connection') || error.includes('timeout')) {
      return {
        icon: '🌐',
        color: 'text-orange-600',
        bgColor: 'bg-orange-100',
        category: 'Conectividade'
      };
    }

    if (error.includes('blocked') || error.includes('banned') || error.includes('spam')) {
      return {
        icon: '🚫',
        color: 'text-red-600',
        bgColor: 'bg-red-100',
        category: 'Bloqueio'
      };
    }

    if (error.includes('rate limit') || error.includes('quota') || error.includes('limit')) {
      return {
        icon: '⏰',
        color: 'text-yellow-600',
        bgColor: 'bg-yellow-100',
        category: 'Rate Limit'
      };
    }

    if (error.includes('invalid') || error.includes('not found') || error.includes('number')) {
      return {
        icon: '📱',
        color: 'text-blue-600',
        bgColor: 'bg-blue-100',
        category: 'Número Inválido'
      };
    }

    if (error.includes('permission') || error.includes('unauthorized') || error.includes('forbidden')) {
      return {
        icon: '🔒',
        color: 'text-purple-600',
        bgColor: 'bg-purple-100',
        category: 'Permissão'
      };
    }

    if (error.includes('session') || error.includes('disconnected') || error.includes('logout')) {
      return {
        icon: '📲',
        color: 'text-indigo-600',
        bgColor: 'bg-indigo-100',
        category: 'Sessão'
      };
    }

    if (error.includes('media') || error.includes('file') || error.includes('download')) {
      return {
        icon: '📁',
        color: 'text-gray-600',
        bgColor: 'bg-gray-100',
        category: 'Mídia'
      };
    }

    // Erro genérico
    return {
      icon: '⚠️',
      color: 'text-red-600',
      bgColor: 'bg-red-100',
      category: 'Erro Geral'
    };
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
        <span className="ml-2 text-gray-600">Carregando campanhas...</span>
      </div>
    );
  }

  // Totais agregados de todas as campanhas em tempo real
  const totalCampaignsCount = campaigns.length;
  const totalContactsCount = campaigns.reduce((acc, c) => acc + (c.totalContacts || 0), 0);
  const totalSentCount = campaigns.reduce((acc, c) => acc + (c.sentCount || 0), 0);
  const totalFailedCount = campaigns.reduce((acc, c) => acc + (c.failedCount || 0), 0);
  const totalProcessedCount = totalSentCount + totalFailedCount;
  const totalRemainingCount = Math.max(0, totalContactsCount - totalProcessedCount);
  const totalOverallPercent = totalContactsCount > 0 ? Math.round((totalSentCount / totalContactsCount) * 100) : 0;
  const totalProcessedPercent = totalContactsCount > 0 ? Math.round((totalProcessedCount / totalContactsCount) * 100) : 0;
  const runningCampaignsCount = campaigns.filter(c => c.status === 'RUNNING').length;

  // Cálculos de dimensionamento da audiência e capacidade combinada
  const manualCount = formData.manualPhones
    ? formData.manualPhones.split(/[\n,;]+/).map(p => p.trim()).filter(Boolean).length
    : 0;

  const selectedTagsContacts = formData.targetTags.reduce((sum, tagId) => {
    const tag = contactTags.find(t => t.id === tagId);
    return sum + (tag?.contactCount || 0);
  }, 0);

  const estimatedAudience = selectedTagsContacts + manualCount;

  const selectedSessionsList = whatsappSessions.filter(s => formData.sessionNames.includes(s.name));
  const combinedAvailableCapacity = selectedSessionsList.reduce((sum, s) => sum + (s.capacity?.available ?? 20), 0);
  const combinedDailyCap = selectedSessionsList.reduce((sum, s) => sum + (s.capacity?.cap ?? 20), 0);
  
  const avgPacingSeconds = selectedSessionsList.length > 0
    ? Math.round(selectedSessionsList.reduce((sum, s) => sum + (s.maturity?.recommendedDelaySeconds ?? 35), 0) / selectedSessionsList.length)
    : 35;

  const conservativeDurationHours = estimatedAudience > 0
    ? ((estimatedAudience * Math.max(30, avgPacingSeconds)) / 3600).toFixed(1)
    : '0';

  const acceleratedPacingSeconds = Math.max(10, Math.min(15, formData.randomDelay || 15));
  const acceleratedDurationHours = estimatedAudience > 0
    ? ((estimatedAudience * acceleratedPacingSeconds) / 3600).toFixed(1)
    : '0';

  const capacityDeficit = Math.max(0, estimatedAudience - combinedAvailableCapacity);
  const recommendedExtraChips = capacityDeficit > 0 ? Math.ceil(capacityDeficit / 60) : 0;

  return (
    <>
      <Header
        title="Campanhas"
        subtitle={`${totalCampaignsCount} campanha(s) · ${totalProcessedCount.toLocaleString('pt-BR')}/${totalContactsCount.toLocaleString('pt-BR')} processadas (${totalSentCount.toLocaleString('pt-BR')} enviadas, ${totalFailedCount.toLocaleString('pt-BR')} falhas · ${totalRemainingCount.toLocaleString('pt-BR')} restantes)`}
        actions={
          <button
            onClick={() => { setEditingCampaignId(null); resetForm(); setShowCreateModal(true); }}
            className="btn-primary"
          >
            + Nova Campanha
          </button>
        }
      />

      <div className="p-4 sm:p-6 space-y-4 sm:space-y-6">
        {/* Cards de Resumo dos Totais em Tempo Real */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <div className="bg-white rounded-xl p-4 border border-gray-100 shadow-sm flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-gray-500 uppercase tracking-wider">Total de Campanhas</p>
              <p className="text-xl sm:text-2xl font-bold text-gray-900 mt-1">{totalCampaignsCount}</p>
              {runningCampaignsCount > 0 ? (
                <span className="inline-flex items-center gap-1 text-[11px] text-blue-600 font-semibold mt-0.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse"></span>
                  {runningCampaignsCount} em execução
                </span>
              ) : (
                <span className="text-[11px] text-gray-400">todas pausadas/concluídas</span>
              )}
            </div>
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M11 5.882V19.24a1.76 1.76 0 01-3.417.592l-2.147-6.15M18 13a3 3 0 100-6M5.436 13.683A4.001 4.001 0 017 6h1.832c4.1 0 7.625-1.234 9.168-3v14c-1.543-1.766-5.067-3-9.168-3H7a3.988 3.988 0 01-1.564-.317z" />
              </svg>
            </div>
          </div>

          <div className="bg-white rounded-xl p-4 border border-gray-100 shadow-sm flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-gray-500 uppercase tracking-wider">Total de Contatos</p>
              <p className="text-xl sm:text-2xl font-bold text-gray-900 mt-1">{totalContactsCount.toLocaleString('pt-BR')}</p>
              <span className="text-[11px] text-gray-500 font-medium">
                {totalRemainingCount > 0 ? `${totalRemainingCount.toLocaleString('pt-BR')} pendentes` : 'Todos processados'}
              </span>
            </div>
            <div className="w-10 h-10 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center">
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
              </svg>
            </div>
          </div>

          <div className="bg-white rounded-xl p-4 border border-gray-100 shadow-sm flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-gray-500 uppercase tracking-wider">Total Enviadas</p>
              <p className="text-xl sm:text-2xl font-bold text-emerald-600 mt-1">
                {totalSentCount.toLocaleString('pt-BR')}
                <span className="text-xs font-normal text-gray-500 ml-1.5">({totalOverallPercent}%)</span>
              </p>
              <div className="w-28 bg-gray-100 rounded-full h-1.5 mt-1 overflow-hidden flex">
                <div className="bg-emerald-500 h-full transition-all duration-500" style={{ width: `${totalOverallPercent}%` }}></div>
                {totalFailedCount > 0 && (
                  <div className="bg-red-500 h-full transition-all duration-500" style={{ width: `${Math.min(100 - totalOverallPercent, Math.round((totalFailedCount / (totalContactsCount || 1)) * 100))}%` }}></div>
                )}
              </div>
            </div>
            <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
          </div>

          <div className="bg-white rounded-xl p-4 border border-gray-100 shadow-sm flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-gray-500 uppercase tracking-wider">Total Processadas</p>
              <p className="text-xl sm:text-2xl font-bold text-gray-900 mt-1">
                {totalProcessedCount.toLocaleString('pt-BR')}
                <span className="text-xs font-normal text-gray-500 ml-1.5">/ {totalContactsCount.toLocaleString('pt-BR')}</span>
              </p>
              <div className="flex items-center gap-2 mt-0.5 text-[11px]">
                <span className="text-emerald-600 font-semibold">{totalSentCount.toLocaleString('pt-BR')} env.</span>
                <span className="text-gray-300">·</span>
                <span className={`${totalFailedCount > 0 ? 'text-red-600 font-semibold' : 'text-gray-400'}`}>{totalFailedCount.toLocaleString('pt-BR')} falhas</span>
              </div>
            </div>
            <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
              </svg>
            </div>
          </div>
        </div>

        <div className="bg-white rounded-xl shadow-sm border border-gray-100">
          <div className="px-6 py-3.5 border-b border-gray-200 flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-2.5">
              <h3 className="text-base font-semibold text-gray-900">Campanhas Criadas</h3>
              {campaigns.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const headers = ['ID', 'Nome da Campanha', 'Status', 'Instâncias', 'Total Contatos', 'Enviadas', 'Falhas', 'Taxa de Entrega (%)', 'Criada em'];
                    const rows = campaigns.map(c => {
                      const total = c.totalContacts || 0;
                      const sent = c.sentCount || 0;
                      const failed = c.failedCount || 0;
                      const rate = total > 0 ? Math.round((sent / total) * 100) : 0;
                      const insts = (c.sessionNames && c.sessionNames.length > 0) ? c.sessionNames.join(' | ') : (c.sessionName || '');
                      return [
                        c.id,
                        `"${String(c.nome || '').replace(/"/g, '""')}"`,
                        c.status,
                        `"${String(insts).replace(/"/g, '""')}"`,
                        total,
                        sent,
                        failed,
                        `${rate}%`,
                        c.createdAt ? new Date(c.createdAt).toLocaleString('pt-BR') : ''
                      ].join(',');
                    });
                    const csv = '\uFEFF' + [headers.join(','), ...rows].join('\n');
                    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `relatorio-campanhas-ruptur-${new Date().toISOString().slice(0, 10)}.csv`;
                    a.click();
                    URL.revokeObjectURL(url);
                  }}
                  className="text-xs text-emerald-700 hover:text-emerald-900 flex items-center gap-1 px-2.5 py-0.5 rounded-full border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 font-semibold transition-colors"
                  title="Exportar relatório completo de campanhas e métricas em CSV (Excel)"
                >
                  📥 Exportar CSV
                </button>
              )}
              <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-gray-100 text-gray-700">
                Total: {totalCampaignsCount}
              </span>
              {campaigns.some(c => c.status === 'RUNNING') && (
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-blue-50 text-blue-700 border border-blue-200">
                  <span className="w-2 h-2 rounded-full bg-blue-500 animate-pulse"></span>
                  Disparando agora
                </span>
              )}
            </div>
            <button
              onClick={() => loadCampaigns(true)}
              disabled={isRefreshing}
              className="text-xs text-gray-500 hover:text-gray-800 flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-gray-200 hover:bg-gray-50 transition-colors"
              title="Atualizar lista em tempo real"
            >
              <svg className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-blue-600' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
              <span>{isRefreshing ? 'Atualizando...' : 'Atualizar'}</span>
            </button>
          </div>

          {campaigns.length === 0 ? (
            <div className="p-6 text-center text-gray-500">
              Nenhuma campanha encontrada. Crie sua primeira campanha para começar.
            </div>
          ) : (
            <div className="divide-y divide-gray-200">
              {campaigns.map((campaign) => {
                const total = campaign.totalContacts || 0;
                const sent = campaign.sentCount || 0;
                const failed = campaign.failedCount || 0;
                const processed = sent + failed;
                const remaining = Math.max(0, total - processed);
                const percentSent = total > 0 ? Math.round((sent / total) * 100) : 0;
                const percentFailed = total > 0 ? Math.round((failed / total) * 100) : 0;
                const percentProcessed = total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 0;
                const instancesCount = (campaign.sessionNames && campaign.sessionNames.length > 0)
                  ? campaign.sessionNames.length
                  : campaign.sessionName ? 1 : 0;

                // Tooltip resumido de instâncias com nomes
                const instancesTooltip = (campaign.sessionNames && campaign.sessionNames.length > 0)
                  ? campaign.sessionNames.map(s => {
                      const matched = whatsappSessions.find(ws => ws.name === s) || (campaign.session?.name === s ? campaign.session : undefined);
                      const phone = formatSessionPhone(matched, s);
                      const lbl = matched?.displayName || matched?.mePushName || s;
                      return `${lbl}${phone ? ' (' + phone + ')' : ''}`;
                    }).join(', ')
                  : 'Nenhuma instância vinculada';

                return (
                <div key={campaign.id} className="px-4 sm:px-6 py-3.5 hover:bg-gray-50/70 transition-colors">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between w-full">
                    {/* Nome, Status e Instâncias Resumidas */}
                    <div className="flex items-center gap-3.5 min-w-0 flex-1">
                      {/* Mini Pizza / Donut de Progresso com Enviados e Falhas */}
                      <CircularProgress
                        percent={percentSent}
                        failedPercent={percentFailed}
                        status={campaign.status}
                        size={44}
                        strokeWidth={4.5}
                      />

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h4 className="text-sm font-semibold text-gray-900 truncate max-w-xs sm:max-w-md" title={campaign.nome}>
                            {campaign.nome}
                          </h4>
                          <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${getStatusColor(campaign.status)}`}>
                            {campaign.status === 'RUNNING' && (
                              <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-ping mr-1"></span>
                            )}
                            {getStatusText(campaign.status)}
                          </span>

                          {/* Badge resumido de instâncias */}
                          {instancesCount > 0 ? (
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium bg-gray-100 text-gray-700 border border-gray-200 cursor-help"
                              title={`Instâncias vinculadas: ${instancesTooltip}`}
                            >
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                              <span>{instancesCount} {instancesCount === 1 ? 'instância' : 'instâncias'}</span>
                            </span>
                          ) : (
                            <span className="text-[11px] text-gray-400">Sem instâncias</span>
                          )}
                        </div>

                        {/* Barra de Progresso Horizontal Bicolor em Tempo Real */}
                        <div className="mt-2 space-y-1 max-w-xl">
                          <div className="flex items-center gap-3">
                            <div className="flex-1 bg-gray-100 rounded-full h-2.5 overflow-hidden border border-gray-200">
                              <div className="h-full flex">
                                <div
                                  style={{ width: `${percentSent}%` }}
                                  className={`transition-all duration-500 ${
                                    campaign.status === 'COMPLETED'
                                      ? 'bg-emerald-500'
                                      : campaign.status === 'RUNNING'
                                      ? 'bg-blue-600'
                                      : campaign.status === 'PAUSED'
                                      ? 'bg-amber-500'
                                      : 'bg-indigo-500'
                                  }`}
                                  title={`${sent} enviados com sucesso`}
                                />
                                {failed > 0 && total > 0 && (
                                  <div
                                    style={{ width: `${Math.min(100 - percentSent, percentFailed)}%` }}
                                    className="bg-red-500 transition-all duration-500"
                                    title={`${failed} falhas`}
                                  />
                                )}
                              </div>
                            </div>
                            <span className="text-xs font-bold text-gray-700 whitespace-nowrap">
                              {percentProcessed}%
                            </span>
                          </div>

                          {/* Discriminativo Total: Processadas (Enviadas + Falhas) / Total de Contatos */}
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-600">
                            <span className="font-semibold text-gray-900">
                              Total: {processed.toLocaleString('pt-BR')} / {total.toLocaleString('pt-BR')}
                            </span>
                            <span className="text-gray-300 hidden sm:inline">|</span>
                            <span className="text-emerald-700 font-medium">
                              ✅ {sent.toLocaleString('pt-BR')} enviadas
                            </span>
                            <span className="text-gray-300 hidden sm:inline">|</span>
                            <span className={failed > 0 ? 'text-red-600 font-medium' : 'text-gray-400'}>
                              ❌ {failed.toLocaleString('pt-BR')} falhas
                            </span>
                            {remaining > 0 && (
                              <>
                                <span className="text-gray-300 hidden sm:inline">|</span>
                                <span className="text-blue-700 font-medium">
                                  ⏳ {remaining.toLocaleString('pt-BR')} pendentes
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Botões de ação */}
                    <div className="flex gap-1 self-end sm:self-auto sm:ml-4">
                      <button
                        onClick={() => handleOpenDyno(campaign.id)}
                        className="px-2 py-1 bg-amber-600 hover:bg-amber-700 text-white text-xs rounded flex items-center gap-1 shadow-sm font-medium transition"
                        title="Cockpit de Telemetria (Vazão, RPM e Saúde dos Canais ao vivo)"
                      >
                        <svg className="w-3 h-3 animate-pulse" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M13 10V3L4 14h7v7l9-11h-7z" />
                        </svg>
                        <span className="hidden md:inline">Cockpit</span>
                      </button>
                      <button
                        onClick={() => handleViewReport(campaign.id)}
                        className="px-2 py-1 bg-blue-600 text-white text-xs rounded hover:bg-blue-700"
                        title="Ver relatório da campanha"
                      >
                        <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 20 20">
                          <path d="M3 4a1 1 0 011-1h12a1 1 0 011 1v2a1 1 0 01-1 1H4a1 1 0 01-1-1V4zM3 10a1 1 0 011-1h6a1 1 0 011 1v6a1 1 0 01-1 1H4a1 1 0 01-1-1v-6zM14 9a1 1 0 00-1 1v6a1 1 0 001 1h2a1 1 0 001-1v-6a1 1 0 00-1-1h-2z" />
                        </svg>
                      </button>
                      {campaign.status === 'DRAFT' && (
                        <button
                          onClick={() => handleToggleCampaign(campaign.id, 'resume')}
                          className="px-2 py-1 bg-green-600 text-white text-xs rounded hover:bg-green-700 flex items-center gap-1 font-medium"
                          title="Iniciar disparos desta campanha"
                        >
                          <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 20 20">
                            <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM9.555 7.168A1 1 0 008 8v4a1 1 0 001.555.832l3-2a1 1 0 000-1.664l-3-2z" clipRule="evenodd" />
                          </svg>
                          Iniciar
                        </button>
                      )}
                      {campaign.status !== 'RUNNING' && (
                        <button onClick={() => handleEditCampaign(campaign)} className="px-2 py-1 bg-slate-600 text-white text-xs rounded hover:bg-slate-700" title="Editar campanha">✎</button>
                      )}
                      <button
                        onClick={() => handleDuplicateCampaign(campaign)}
                        className="px-2 py-1 bg-indigo-600 hover:bg-indigo-700 text-white text-xs rounded flex items-center gap-1 shadow-sm font-medium transition"
                        title="Duplicar esta campanha ou rascunho"
                      >
                        <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                        </svg>
                        <span className="hidden md:inline">Duplicar</span>
                      </button>
                      {false && (null
                      )}
                      {campaign.status === 'RUNNING' && (
                        <button
                          onClick={() => handleToggleCampaign(campaign.id, 'pause')}
                          className="px-2 py-1 bg-yellow-600 text-white text-xs rounded hover:bg-yellow-700"
                          title="Pausar campanha"
                        >
                          <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 20 20">
                            <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zM7 8a1 1 0 012 0v4a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v4a1 1 0 102 0V8a1 1 0 00-1-1z" clipRule="evenodd" />
                          </svg>
                        </button>
                      )}
                      {campaign.status === 'PAUSED' && (
                        <button
                          onClick={() => handleToggleCampaign(campaign.id, 'resume')}
                          className="px-2 py-1 bg-green-600 text-white text-xs rounded hover:bg-green-700"
                          title="Retomar campanha de onde parou"
                        >
                          <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 20 20">
                            <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM9.555 7.168A1 1 0 008 8v4a1 1 0 001.555.832l3-2a1 1 0 000-1.664l-3-2z" clipRule="evenodd" />
                          </svg>
                        </button>
                      )}
                      {campaign.status !== 'RUNNING' && (
                        <button
                          onClick={() => handleToggleCampaign(campaign.id, 'restart')}
                          className="px-2 py-1 bg-orange-600 hover:bg-orange-700 text-white text-xs rounded flex items-center gap-1 shadow-sm font-medium transition"
                          title="Iniciar disparos do zero (reenfileirar todas as listas e contatos manuais desde o início)"
                        >
                          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                          </svg>
                          <span className="hidden md:inline">Iniciar do Zero</span>
                        </button>
                      )}
                      {campaign.status !== 'RUNNING' && (
                        <button
                          onClick={() => handleDeleteCampaign(campaign.id)}
                          className="px-2 py-1 bg-red-600 text-white text-xs rounded hover:bg-red-700"
                          title="Excluir campanha"
                        >
                          <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 20 20">
                            <path fillRule="evenodd" d="M9 2a1 1 0 000 2h2a1 1 0 100-2H9z" clipRule="evenodd" />
                            <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                          </svg>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
              })}
            </div>
          )}
        </div>

        {/* Modal de Criação */}
        {showCreateModal && (
          <Portal>
            <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 backdrop-blur-sm" style={{ zIndex: 9999 }}>
            <div className="bg-white rounded-lg shadow-xl max-w-[1600px] w-full max-h-[95vh] overflow-x-hidden overflow-y-auto">
              <div className="flex justify-between items-start gap-3 p-4 sm:p-6 border-b bg-gradient-to-r from-blue-50 to-indigo-50">
                <div>
                  <h3 className="text-xl font-semibold text-gray-900">{editingCampaignId ? 'Editar Campanha' : 'Nova Campanha'}</h3>
                  <p className="text-sm text-gray-600 mt-1">Configure sua campanha de mensagens WhatsApp</p>
                </div>
                <button
                  onClick={() => { setShowCreateModal(false); setEditingCampaignId(null); resetForm(); }}
                  className="text-gray-400 hover:text-gray-600 hover:bg-gray-100 p-2 rounded-full transition-colors"
                >
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>

              <form onSubmit={handleCreateCampaign} className="p-4 sm:p-6">
                <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-[minmax(280px,.8fr)_minmax(420px,1.2fr)_296px] gap-5 sm:gap-8">

                  {/* COLUNA ESQUERDA - Informações Básicas */}
                  <div className="space-y-6">
                    <div className="bg-blue-50 rounded-lg p-4 border border-blue-200">
                      <h4 className="text-lg font-semibold text-blue-900 mb-2">Informações Básicas</h4>
                      <p className="text-sm text-blue-700">Configure os dados fundamentais da sua campanha</p>
                    </div>

                    {/* Nome da Campanha */}
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        Nome da Campanha *
                      </label>
                      <input
                        type="text"
                        value={formData.nome}
                        onChange={(e) => setFormData(prev => ({ ...prev, nome: e.target.value }))}
                        className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                        placeholder="Ex: Promoção Black Friday 2024"
                        required
                      />
                    </div>

                    {/* Categorias de Contatos */}
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <label className="block text-sm font-medium text-gray-700">
                          Categorias de Contatos *
                        </label>
                        {contactTags.length > 0 && (
                          <button
                            type="button"
                            onClick={handleSelectAllTags}
                            className="text-xs text-blue-600 hover:text-blue-700 font-medium underline"
                          >
                            {formData.targetTags.length === contactTags.length ? 'Desmarcar todas' : 'Selecionar todas'}
                          </button>
                        )}
                      </div>
                      <p className="text-xs text-gray-500 mb-3">Selecione as listas e arraste para definir a prioridade de envio (a #1 é disparada primeiro)</p>

                      {/* Listas selecionadas — ordenáveis por arrastar e soltar */}
                      {formData.targetTags.length > 0 && (
                        <div className="mb-3 border border-blue-200 rounded-md p-2 bg-blue-50/50">
                          <div className="flex items-center justify-between px-1 mb-1.5">
                            <span className="text-[11px] font-semibold text-blue-900 uppercase tracking-wide">Ordem de prioridade de envio</span>
                            <span className="text-[11px] text-blue-700">⇅ clique e arraste</span>
                          </div>
                          <ul className="space-y-1.5">
                            {formData.targetTags.map((tagId, index) => {
                              const tag = contactTags.find(t => t.id === tagId);
                              const isDragging = draggedTagIndex === index;
                              const isOver = dragOverTagIndex === index && draggedTagIndex !== null && draggedTagIndex !== index;
                              return (
                                <li
                                  key={tagId}
                                  draggable
                                  onDragStart={(e) => handleTagDragStart(e, index)}
                                  onDragOver={(e) => handleTagDragOver(e, index)}
                                  onDragLeave={() => setDragOverTagIndex(null)}
                                  onDrop={(e) => handleTagDrop(e, index)}
                                  onDragEnd={handleTagDragEnd}
                                  className={`flex items-center gap-2 p-2 rounded-md bg-white border select-none cursor-grab active:cursor-grabbing transition-all ${
                                    isDragging ? 'opacity-40 border-blue-300' : 'border-gray-200 hover:border-blue-300'
                                  } ${isOver ? 'ring-2 ring-blue-400 border-blue-400' : ''}`}
                                >
                                  <svg className="w-4 h-4 text-gray-400 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
                                    <path d="M7 4a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0zm0 6a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0zm-1.5 7.5a1.5 1.5 0 100-3 1.5 1.5 0 000 3zM16 4a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0zm-1.5 7.5a1.5 1.5 0 100-3 1.5 1.5 0 000 3zm1.5 4.5a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0z" />
                                  </svg>
                                  <span className="w-6 h-6 rounded-full bg-blue-600 text-white text-xs font-bold flex items-center justify-center flex-shrink-0">
                                    {index + 1}
                                  </span>
                                  <span className="text-sm text-gray-800 font-medium flex-1 truncate">{tag?.nome || 'Categoria removida'}</span>
                                  <div className="flex items-center gap-0.5">
                                    <button
                                      type="button"
                                      onClick={() => moveTag(index, index - 1)}
                                      disabled={index === 0}
                                      className="p-1 text-gray-400 hover:text-blue-600 disabled:opacity-30 disabled:cursor-not-allowed"
                                      title="Subir prioridade"
                                    >▲</button>
                                    <button
                                      type="button"
                                      onClick={() => moveTag(index, index + 1)}
                                      disabled={index === formData.targetTags.length - 1}
                                      className="p-1 text-gray-400 hover:text-blue-600 disabled:opacity-30 disabled:cursor-not-allowed"
                                      title="Descer prioridade"
                                    >▼</button>
                                    <button
                                      type="button"
                                      onClick={() => handleTagToggle(tagId)}
                                      className="p-1 text-gray-400 hover:text-red-600"
                                      title="Remover da campanha"
                                    >✕</button>
                                  </div>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      )}

                      {/* Listas disponíveis (não selecionadas) */}
                      <div className="max-h-40 overflow-y-auto border border-gray-300 rounded-md p-3 bg-gray-50">
                        {contactTags.filter(tag => !formData.targetTags.includes(tag.id)).map((tag) => (
                          <label key={tag.id} className="flex items-center space-x-2 mb-2 p-2 rounded hover:bg-white cursor-pointer">
                            <input
                              type="checkbox"
                              checked={false}
                              onChange={() => handleTagToggle(tag.id)}
                              className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                            />
                            <span className="text-sm text-gray-700 font-medium">{tag.nome}</span>
                          </label>
                        ))}
                        {contactTags.length === 0 && (
                          <p className="text-sm text-gray-500 text-center py-4">Nenhuma categoria disponível</p>
                        )}
                        {contactTags.length > 0 && contactTags.every(tag => formData.targetTags.includes(tag.id)) && (
                          <p className="text-xs text-gray-500 text-center py-2">Todas as listas já foram adicionadas</p>
                        )}
                      </div>
                      {formData.targetTags.length > 0 && (
                        <p className="text-xs text-green-600 mt-2">✅ {formData.targetTags.length} categoria(s) selecionada(s) · envio na ordem de prioridade acima; números manuais entram por último</p>
                      )}
                    </div>

                    {/* Leads adicionados manualmente */}
                    <div>
                      <label htmlFor="manual-phones" className="block text-sm font-medium text-gray-700 mb-2">
                        Leads manuais (opcional)
                      </label>
                      <textarea
                        id="manual-phones"
                        value={formData.manualPhones}
                        onChange={(e) => setFormData(prev => ({ ...prev, manualPhones: e.target.value }))}
                        rows={4}
                        className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 font-mono text-sm"
                        placeholder={'5511999999999\n5511988888888, 5511977777777'}
                      />
                      <p className="text-xs text-gray-500 mt-1">
                        Informe um número por linha ou separe por vírgula, ponto e vírgula ou espaços. Use DDI e somente números (ex.: 5511999999999). Os números serão adicionados aos contatos desta campanha.
                      </p>
                    </div>

                    {/* Consolidador de Capacidade & Dimensionamento Operacional */}
                    <div className="rounded-xl border border-gray-200 bg-gradient-to-b from-gray-50 to-white p-3.5 shadow-sm mb-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-2 pb-2 border-b border-gray-200">
                        <div className="flex items-center gap-2">
                          <span className="text-base">⚡</span>
                          <h4 className="text-sm font-bold text-gray-900">
                            Dimensionamento de Capacidade & Ritmo Seguro
                          </h4>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <span className="text-gray-500">Audiência:</span>
                          <span className="font-bold text-gray-900 bg-gray-100 px-2 py-0.5 rounded-md border border-gray-300">
                            👥 {estimatedAudience.toLocaleString('pt-BR')} leads
                          </span>
                          <span className="text-gray-300">|</span>
                          <span className="text-gray-500">Capacidade da Frota:</span>
                          <span className={`font-bold px-2 py-0.5 rounded-md border ${
                            capacityDeficit > 0
                              ? 'bg-amber-100 text-amber-900 border-amber-300'
                              : 'bg-emerald-100 text-emerald-900 border-emerald-300'
                          }`}>
                            🔋 {combinedAvailableCapacity.toLocaleString('pt-BR')} msgs/dia
                          </span>
                        </div>
                      </div>

                      {selectedSessionsList.length === 0 ? (
                        <p className="text-xs text-gray-500 py-1">
                          ℹ️ Selecione as conexões WhatsApp abaixo para dimensionar tempo, ritmo e capacidade combinada de envio.
                        </p>
                      ) : (
                        <div className="space-y-2.5">
                          {capacityDeficit > 0 ? (
                            <div className="p-2.5 bg-amber-50/90 border border-amber-300 rounded-lg text-xs text-amber-900 space-y-1">
                              <div className="flex items-center gap-1.5 font-bold text-amber-950">
                                <span>⚠️</span>
                                <span>Audiência ({estimatedAudience.toLocaleString('pt-BR')} leads) excede a capacidade diária recomendada ({combinedAvailableCapacity.toLocaleString('pt-BR')} msgs)</span>
                              </div>
                              <p className="text-amber-800 text-[11px] leading-relaxed">
                                Déficit de <strong>{capacityDeficit.toLocaleString('pt-BR')} disparos</strong> hoje. Para absorver sem aceleração, você pode <strong>estender o tempo da campanha</strong> ou <strong>adicionar +{recommendedExtraChips} instância(s)</strong> de suporte.
                              </p>
                            </div>
                          ) : (
                            <div className="p-2 bg-emerald-50 border border-emerald-300 rounded-lg text-xs text-emerald-900 flex items-center justify-between gap-2">
                              <span>✅ <strong>Capacidade Adequada:</strong> A frota selecionada absorve os {estimatedAudience.toLocaleString('pt-BR')} leads com folga e segurança.</span>
                              <span className="font-semibold text-emerald-800 text-[11px]">
                                {estimatedAudience > 0 ? Math.round((estimatedAudience / (combinedAvailableCapacity || 1)) * 100) : 0}% da frota
                              </span>
                            </div>
                          )}

                          {/* Comparativo de Cenários */}
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                            <div className="p-2 rounded-lg border border-blue-200 bg-blue-50/60">
                              <div className="flex items-center justify-between font-bold text-blue-900 mb-0.5">
                                <span>🛡️ Ritmo Seguro (Maturidade)</span>
                                <span className="px-1.5 py-0.2 rounded bg-blue-100 text-blue-800 font-mono text-[11px]">~{conservativeDurationHours}h</span>
                              </div>
                              <p className="text-blue-800 text-[11px]">
                                Intervalo inteligente de <strong>~{avgPacingSeconds}s</strong> adaptado à saúde e maturidade dos chips.
                              </p>
                            </div>

                            <div className="p-2 rounded-lg border border-purple-200 bg-purple-50/60">
                              <div className="flex items-center justify-between font-bold text-purple-900 mb-0.5">
                                <span>⚡ Ritmo Acelerado</span>
                                <span className="px-1.5 py-0.2 rounded bg-purple-100 text-purple-800 font-mono text-[11px]">~{acceleratedDurationHours}h</span>
                              </div>
                              <p className="text-purple-800 text-[11px]">
                                Intervalo de <strong>~{acceleratedPacingSeconds}s</strong> ({formData.randomDelay}s delay). Requer duplo check caso exceda o teto seguro.
                              </p>
                            </div>
                          </div>

                          {/* Duplo Check Não-Bloqueante */}
                          {capacityDeficit > 0 && formData.sendMode !== 'draft' && (
                            <div className="p-2.5 bg-amber-100/80 border border-amber-400 rounded-lg">
                              <label className="flex items-start gap-2 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={riskAcknowledged}
                                  onChange={(e) => setRiskAcknowledged(e.target.checked)}
                                  className="mt-0.5 h-4 w-4 text-amber-700 rounded border-amber-400 focus:ring-amber-500 flex-shrink-0"
                                />
                                <span className="text-xs text-amber-950 font-medium leading-relaxed select-none">
                                  <strong>Confirmação Operacional (Duplo Check):</strong> Estou ciente de que o volume de {estimatedAudience.toLocaleString('pt-BR')} leads excede a capacidade diária recomendada ({combinedAvailableCapacity.toLocaleString('pt-BR')}) para a maturidade atual das instâncias e <u>autorizo o envio com aceleração operacional</u>.
                                </span>
                              </label>
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Conexões WhatsApp — High-Scale Resource Selector (100+ instâncias) */}
                    <div className="rounded-xl border border-gray-200 bg-white p-3.5 shadow-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                        <div className="flex items-center gap-2">
                          <label className="block text-sm font-semibold text-gray-900">
                            📱 Instâncias WhatsApp do Disparo *
                          </label>
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                            {formData.sessionNames.length} / {whatsappSessions.length} selecionada(s)
                          </span>
                        </div>
                        {whatsappSessions.length > 0 && (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={handleSelectAllSessions}
                              className="text-xs px-2.5 py-1 rounded bg-blue-50 text-blue-700 hover:bg-blue-100 font-medium border border-blue-200 transition-colors"
                            >
                              {formData.sessionNames.length === whatsappSessions.length ? 'Desmarcar todas' : `Selecionar todas (${whatsappSessions.length})`}
                            </button>
                            {formData.sessionNames.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setFormData(prev => ({ ...prev, sessionNames: [] }))}
                                className="text-xs px-2 py-1 rounded bg-gray-100 text-gray-600 hover:bg-gray-200 font-medium"
                              >
                                Limpar
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="mb-3 p-2.5 bg-emerald-50/70 border border-emerald-200 rounded-lg flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs text-emerald-800">
                          <span>🔄</span>
                          <span>
                            <strong>Multi-Instância com Failover:</strong> Os disparos são distribuídos automaticamente entre as instâncias selecionadas.
                          </span>
                        </div>
                      </div>

                      {/* Barra de busca e filtros rápidos para escalar até 100+ instâncias */}
                      {whatsappSessions.length > 0 && (
                        <div className="space-y-2 mb-3">
                          <div className="relative">
                            <input
                              type="text"
                              value={sessionSearch}
                              onChange={(e) => setSessionSearch(e.target.value)}
                              placeholder="🔍 Buscar instância por nome, número (+55...) ou perfil..."
                              className="w-full pl-3 pr-8 py-1.5 text-xs border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-gray-50 focus:bg-white"
                            />
                            {sessionSearch && (
                              <button
                                type="button"
                                onClick={() => setSessionSearch('')}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-xs"
                              >
                                ✕
                              </button>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <div className="flex items-center gap-1">
                              {([
                                { id: 'all', label: `Todas (${whatsappSessions.length})` },
                                { id: 'selected', label: `Selecionadas (${formData.sessionNames.length})` },
                                { id: 'unselected', label: `Disponíveis (${Math.max(0, whatsappSessions.length - formData.sessionNames.length)})` }
                              ] as const).map(tab => (
                                <button
                                  key={tab.id}
                                  type="button"
                                  onClick={() => setSessionFilterTab(tab.id)}
                                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                                    sessionFilterTab === tab.id
                                      ? 'bg-emerald-700 text-white shadow-sm'
                                      : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                                  }`}
                                >
                                  {tab.label}
                                </button>
                              ))}
                            </div>

                            {sessionSearch.trim() !== '' && (
                              <button
                                type="button"
                                onClick={() => {
                                  const q = sessionSearch.toLowerCase().trim();
                                  const matchingNames = whatsappSessions
                                    .filter(s => {
                                      const phone = formatSessionPhone(s);
                                      const hay = `${s.displayName || ''} ${s.name || ''} ${s.mePushName || ''} ${s.meId || ''} ${phone}`.toLowerCase();
                                      return hay.includes(q);
                                    })
                                    .map(s => s.name);
                                  setFormData(prev => ({
                                    ...prev,
                                    sessionNames: Array.from(new Set([...prev.sessionNames, ...matchingNames]))
                                  }));
                                }}
                                className="text-xs text-emerald-700 hover:text-emerald-900 font-semibold underline"
                              >
                                + Marcar filtradas
                              </button>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Grid de Cards das Instâncias com Foto + Telefone */}
                      <div className="max-h-80 overflow-y-auto border border-gray-200 rounded-lg p-2 bg-gray-50/70">
                        {whatsappSessions.length === 0 ? (
                          <p className="text-sm text-gray-500 text-center py-6">
                            Nenhuma conexão WhatsApp ativa encontrada. Conecte ou sincronize suas instâncias na aba Conexões.
                          </p>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {whatsappSessions
                              .filter((session) => {
                                const isSel = formData.sessionNames.includes(session.name);
                                if (sessionFilterTab === 'selected' && !isSel) return false;
                                if (sessionFilterTab === 'unselected' && isSel) return false;
                                if (!sessionSearch.trim()) return true;
                                const q = sessionSearch.toLowerCase().trim();
                                const phone = formatSessionPhone(session);
                                const hay = `${session.displayName || ''} ${session.name || ''} ${session.mePushName || ''} ${session.meId || ''} ${phone}`.toLowerCase();
                                return hay.includes(q);
                              })
                              .map((session) => {
                                const isSelected = formData.sessionNames.includes(session.name);
                                const formattedPhone = formatSessionPhone(session);
                                const primaryName = session.displayName || session.name;
                                const pushName = session.mePushName && session.mePushName !== primaryName ? session.mePushName : null;

                                return (
                                  <label
                                    key={session.name}
                                    className={`flex items-center gap-2.5 p-2.5 rounded-lg border cursor-pointer transition-all select-none ${
                                      isSelected
                                        ? 'border-emerald-500 bg-emerald-50/80 ring-1 ring-emerald-500 shadow-sm'
                                        : 'border-gray-200 bg-white hover:border-emerald-300 hover:bg-gray-50'
                                    }`}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={isSelected}
                                      onChange={() => handleSessionToggle(session.name)}
                                      className="rounded border-gray-300 text-emerald-600 focus:ring-emerald-500 h-4 w-4 flex-shrink-0"
                                    />
                                    <SessionAvatar session={session} size="md" />
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center justify-between gap-1">
                                        <span className="text-xs font-bold text-gray-900 truncate" title={primaryName}>
                                          {primaryName}
                                        </span>
                                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-600 font-medium flex-shrink-0">
                                          {session.provider === 'UAZAPI' ? 'Uazapi' : session.provider || 'WA'}
                                        </span>
                                      </div>
                                      {pushName && (
                                        <span className="text-[11px] text-gray-600 block truncate" title={pushName}>
                                          👤 {pushName}
                                        </span>
                                      )}
                                      <div className="mt-1 flex flex-wrap items-center gap-1">
                                        {formattedPhone ? (
                                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-mono font-semibold bg-emerald-100/90 text-emerald-900 border border-emerald-200 truncate">
                                            📱 {formattedPhone}
                                          </span>
                                        ) : (
                                          <span className="text-[10px] text-gray-400 italic">Sem número identificado</span>
                                        )}
                                        {session.maturity?.phase === 'MATURE' && (
                                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold border border-emerald-300">
                                            ⭐ Maduro ({session.capacity?.available ?? 150} disp.)
                                          </span>
                                        )}
                                        {session.maturity?.phase === 'WARM' && (
                                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-orange-100 text-orange-800 font-bold border border-orange-300">
                                            🔥 Aquecido ({session.capacity?.available ?? 80} disp.)
                                          </span>
                                        )}
                                        {session.maturity?.phase === 'WARMING' && (
                                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-bold border border-amber-300">
                                            🌱 Aquecendo ({session.capacity?.available ?? 40} disp.)
                                          </span>
                                        )}
                                        {(!session.maturity || session.maturity.phase === 'COLD') && (
                                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 font-bold border border-blue-300">
                                            🧊 Frio ({session.capacity?.available ?? 15} disp.)
                                          </span>
                                        )}
                                        {session.dispatch?.inCooldown && (
                                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-100 text-purple-800 font-semibold border border-purple-300">
                                            ⏳ Cooldown (~{session.dispatch.cooldownRemainingMinutes}m)
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  </label>
                                );
                              })}
                          </div>
                        )}
                      </div>

                      {/* Resumo visual rápido das instâncias selecionadas */}
                      {formData.sessionNames.length > 0 && (
                        <div className="mt-2.5 pt-2.5 border-t border-gray-200">
                          <div className="flex items-center justify-between mb-1.5">
                            <span className="text-xs font-semibold text-emerald-800">
                              ✅ {formData.sessionNames.length} instância(s) pronta(s) para o disparo:
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                            {formData.sessionNames.map((sName) => {
                              const sObj = whatsappSessions.find(w => w.name === sName);
                              const phone = formatSessionPhone(sObj, sName);
                              const label = sObj?.displayName || sObj?.mePushName || sName;
                              return (
                                <span
                                  key={sName}
                                  className="inline-flex items-center gap-1.5 pl-1 pr-2 py-0.5 rounded-full text-xs bg-emerald-50 text-emerald-900 border border-emerald-300 shadow-2xs"
                                >
                                  <SessionAvatar session={sObj || { name: sName }} size="sm" />
                                  <span className="font-medium max-w-[110px] truncate">{label}</span>
                                  {phone && <span className="font-mono text-[10px] text-emerald-700">{phone}</span>}
                                  <button
                                    type="button"
                                    onClick={() => handleSessionToggle(sName)}
                                    className="ml-0.5 text-emerald-700 hover:text-red-600 font-bold"
                                    title="Remover desta campanha"
                                  >
                                    ×
                                  </button>
                                </span>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Configuração de Envio */}
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        Tempo de Randomização (segundos)
                      </label>
                      <input
                        type="number"
                        min="0"
                        max="300"
                        value={formData.randomDelay}
                        onChange={(e) => setFormData(prev => ({ ...prev, randomDelay: parseInt(e.target.value) }))}
                        className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                      <p className="text-xs text-gray-500 mt-1">
                        ⏱️ Intervalo aleatório entre envios (0-{formData.randomDelay}s) para evitar bloqueios
                      </p>
                    </div>

                    {/* Modo de Envio */}
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        Quando Enviar
                      </label>
                      <div className="space-y-3">
                        <label className="flex items-center space-x-2 p-3 border rounded-lg hover:bg-gray-50 cursor-pointer">
                          <input
                            type="radio"
                            name="sendMode"
                            checked={formData.sendMode === 'immediate'}
                            onChange={() => setFormData(prev => ({ ...prev, sendMode: 'immediate', startImmediately: true }))}
                            className="text-blue-600 focus:ring-blue-500"
                          />
                          <div>
                            <span className="text-sm font-medium text-gray-700">🚀 Iniciar imediatamente</span>
                            <p className="text-xs text-gray-500">A campanha começará a enviar mensagens assim que for salva</p>
                          </div>
                        </label>
                        <label className="flex items-center space-x-2 p-3 border rounded-lg hover:bg-gray-50 cursor-pointer">
                          <input
                            type="radio"
                            name="sendMode"
                            checked={formData.sendMode === 'scheduled'}
                            onChange={() => setFormData(prev => ({ ...prev, sendMode: 'scheduled', startImmediately: false }))}
                            className="text-blue-600 focus:ring-blue-500"
                          />
                          <div>
                            <span className="text-sm font-medium text-gray-700">📅 Agendar para:</span>
                            <p className="text-xs text-gray-500">Escolha data e hora específicas para o disparo</p>
                          </div>
                        </label>
                        {formData.sendMode === 'scheduled' && (
                          <input
                            type="datetime-local"
                            value={formData.scheduledFor}
                            onChange={(e) => setFormData(prev => ({ ...prev, scheduledFor: e.target.value }))}
                            className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 ml-6"
                            required={formData.sendMode === 'scheduled'}
                          />
                        )}
                        <label className="flex items-center space-x-2 p-3 border rounded-lg hover:bg-gray-50 cursor-pointer">
                          <input
                            type="radio"
                            name="sendMode"
                            checked={formData.sendMode === 'draft'}
                            onChange={() => setFormData(prev => ({ ...prev, sendMode: 'draft', startImmediately: false, scheduledFor: '' }))}
                            className="text-blue-600 focus:ring-blue-500"
                          />
                          <div>
                            <span className="text-sm font-medium text-gray-700">📝 Salvar como rascunho</span>
                            <p className="text-xs text-gray-500">A campanha fica salva como rascunho sem iniciar envios</p>
                          </div>
                        </label>
                      </div>
                    </div>
                  </div>

                  {/* COLUNA DIREITA - Mensagens */}
                  <div className="space-y-6">
                    <div className="bg-purple-50 rounded-lg p-4 border border-purple-200">
                      <h4 className="text-lg font-semibold text-purple-900 mb-2">💬 Mensagens da Campanha</h4>
                      <p className="text-sm text-purple-700">Composição Uazapi é o padrão. A prévia permanece visível durante toda a edição.</p>
                    </div>

                    <div>
                      <div className="mb-4 p-3 bg-blue-50 border border-blue-200 rounded-lg">
                        <div className="flex items-start">
                          <svg className="h-5 w-5 text-blue-400 mt-0.5 mr-2" fill="currentColor" viewBox="0 0 20 20">
                            <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
                          </svg>
                          <div>
                            <h4 className="text-sm font-medium text-blue-800">💡 Variáveis Dinâmicas</h4>
                            <p className="text-sm text-blue-700 mt-1">
                              Personalize suas mensagens com:
                              <span className="block mt-1">
                                <code className="bg-blue-100 px-1 rounded mx-1">{'{{nome}}'}</code>
                                <code className="bg-blue-100 px-1 rounded mx-1">{'{{telefone}}'}</code>
                                <code className="bg-blue-100 px-1 rounded mx-1">{'{{email}}'}</code>
                                <code className="bg-blue-100 px-1 rounded mx-1">{'{{categoria}}'}</code>
                                <code className="bg-blue-100 px-1 rounded mx-1">{'{{observacoes}}'}</code>
                              </span>
                            </p>
                          </div>
                        </div>
                      </div>

                      <div className="space-y-4">
                        <div className="flex justify-between items-center">
                          <p className="text-sm text-gray-600">Adicione uma ou mais mensagens para serem enviadas em sequência</p>
                          <button
                            type="button"
                            onClick={() => {
                              const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                              const newSequence = [...currentSequence, { type: 'uazapi', content: { composition: { type: 'text', text: '' } } }];
                              setFormData(prev => ({
                                ...prev,
                                messageContent: { sequence: newSequence }
                              }));
                            }}
                            className="px-3 py-2 bg-blue-600 text-white text-sm rounded-md hover:bg-blue-700 flex items-center gap-2"
                          >
                            Nova mensagem
                          </button>
                        </div>

                        <div className="space-y-3">
                          {('sequence' in formData.messageContent) && formData.messageContent.sequence.map((item, index) => (
                            <div
                              key={index}
                              draggable
                              onDragStart={() => handleDragStart(index)}
                              onDragOver={(e) => handleDragOver(e, index)}
                              onDrop={(e) => handleDrop(e, index)}
                              onDragEnd={handleDragEnd}
                              className={`border rounded-lg p-4 transition-all cursor-move ${
                                draggedIndex === index
                                  ? 'border-blue-500 bg-blue-50 opacity-50'
                                  : draggedIndex !== null
                                  ? 'border-gray-300 bg-gray-50'
                                  : 'border-gray-200 bg-white hover:border-gray-300'
                              }`}
                            >
                              <div className="flex justify-between items-center mb-3">
                                <div className="flex items-center gap-2">
                                  <span className="text-gray-400 cursor-move text-xl">⋮⋮</span>
                                  <span className="text-sm font-medium text-gray-600">Mensagem {index + 1}</span>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                    const newSequence = currentSequence.filter((_, i) => i !== index);
                                    setFormData(prev => ({
                                      ...prev,
                                      messageContent: { sequence: newSequence }
                                    }));
                                  }}
                                  className="text-red-600 hover:text-red-800"
                                >
                                  Remover
                                </button>
                              </div>

                              <div className="space-y-3">
                                <select
                                  value={item.type}
                                  onChange={(e) => {
                                    const newType = e.target.value;
                                    const prevHeader = item.content?.headerText || item.content?.composition?.headerText || '';
                                    const prevText = item.content?.text || item.content?.caption || item.content?.composition?.text || '';
                                    let newContent;
                                    switch (newType) {
                                      case 'uazapi':
                                        newContent = { composition: { type: 'text', headerText: prevHeader, text: prevText } };
                                        break;
                                      case 'text':
                                        newContent = { headerText: prevHeader, text: prevText };
                                        break;
                                      case 'document':
                                        newContent = { headerText: prevHeader, url: item.content?.url || '', fileName: '', caption: prevText };
                                        break;
                                      case 'openai':
                                        newContent = { model: '', system: '', user: '' };
                                        break;
                                      case 'groq':
                                        newContent = { model: '', system: '', user: '' };
                                        break;
                                      case 'openrouter':
                                        newContent = { model: 'openai/gpt-4o-mini', system: '', user: '' };
                                        break;
                                      case 'omnirouter':
                                        newContent = { model: 'auto', system: '', user: '' };
                                        break;
                                      case 'wait':
                                        newContent = { waitTime: 30 };
                                        break;
                                      default:
                                        newContent = { headerText: prevHeader, url: item.content?.url || '', caption: prevText };
                                        break;
                                    }

                                    const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                    const newSequence = currentSequence.map((seqItem, i) =>
                                      i === index ? { type: newType, content: newContent } : seqItem
                                    );
                                    setFormData(prev => ({
                                      ...prev,
                                      messageContent: { sequence: newSequence }
                                    }));
                                  }}
                                  className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                                >
                                  <option value="uazapi">🧩 Uazapi — composição completa (padrão)</option>
                                  <option value="text">💬 Texto legado</option>
                                  <option value="image">🖼️ Imagem</option>
                                  <option value="video">🎬 Vídeo</option>
                                  <option value="audio">🎵 Áudio</option>
                                  <option value="document">📄 Arquivo</option>
                                  <option value="openai">🤖 OpenAI</option>
                                  <option value="groq">⚡ Groq AI</option>
                                  <option value="openrouter">🌐 OpenRouter AI (+300 modelos)</option>
                                  <option value="omnirouter">🧭 OmniRouter AI (Multi-LLM)</option>
                                  <option value="wait">⏱️ Espera</option>
                                </select>

                                {item.type === 'uazapi' && (
                                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4">
                                    <div className="mb-3"><strong className="text-sm text-emerald-900">Composição Uazapi experimental</strong><p className="text-xs text-emerald-800">Os campos abaixo são enviados como payload estruturado pela rota documentada da Uazapi. Use somente em conexões Uazapi.</p></div>
                                    <UazapiConfig value={item.content.composition || item.content} showPreview={false} onChange={(composition) => {
                                      const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                      const newSequence = currentSequence.map((seqItem, i) => i === index ? { ...seqItem, content: { ...seqItem.content, composition } } : seqItem);
                                      setFormData(prev => ({ ...prev, messageContent: { sequence: newSequence } }));
                                    }} />
                                  </div>
                                )}

                                {item.type === 'text' && (
                                  <div className="space-y-3">
                                    {/* Bloco de Cabeçalho (Header) para Texto */}
                                    <div className="rounded-lg border border-blue-200 bg-blue-50/50 p-3 space-y-1.5">
                                      <div className="flex items-center justify-between">
                                        <label className="block text-xs font-semibold text-blue-900">
                                          📌 Cabeçalho / Header (opcional — aparece em destaque no topo)
                                        </label>
                                        {item.content.headerText && (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                              const newSequence = currentSequence.map((seqItem, i) =>
                                                i === index ? { ...seqItem, content: { ...seqItem.content, headerText: '' } } : seqItem
                                              );
                                              setFormData(prev => ({ ...prev, messageContent: { sequence: newSequence } }));
                                            }}
                                            className="text-xs text-red-600 hover:text-red-800"
                                          >
                                            Limpar
                                          </button>
                                        )}
                                      </div>
                                      <input
                                        type="text"
                                        placeholder="Digite o cabeçalho da mensagem (ex: Olá {{nome}} — Aviso Importante)"
                                        value={item.content.headerText || ''}
                                        onChange={(e) => {
                                          const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                          const newSequence = currentSequence.map((seqItem, i) =>
                                            i === index ? { ...seqItem, content: { ...seqItem.content, headerText: e.target.value } } : seqItem
                                          );
                                          setFormData(prev => ({ ...prev, messageContent: { sequence: newSequence } }));
                                        }}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                                      />
                                      <div className="flex flex-wrap gap-1">
                                        <span className="text-xs text-gray-500">Variáveis no cabeçalho:</span>
                                        {['{{nome}}', '{{telefone}}'].map((variable) => (
                                          <button
                                            key={variable}
                                            type="button"
                                            onClick={() => {
                                              const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                              const curH = currentSequence[index]?.content?.headerText || '';
                                              const newSequence = currentSequence.map((seqItem, i) =>
                                                i === index ? { ...seqItem, content: { ...seqItem.content, headerText: curH + variable } } : seqItem
                                              );
                                              setFormData(prev => ({ ...prev, messageContent: { sequence: newSequence } }));
                                            }}
                                            className="px-2 py-0.5 bg-blue-100 text-blue-700 text-xs rounded hover:bg-blue-200"
                                          >
                                            {variable}
                                          </button>
                                        ))}
                                      </div>
                                    </div>

                                    {/* Checkbox para usar variações */}
                                    <div className="flex items-center space-x-2">
                                      <input
                                        type="checkbox"
                                        id={`useVariations-${index}`}
                                        checked={item.content.useVariations || false}
                                        onChange={(e) => {
                                          const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                          const newSequence = currentSequence.map((seqItem, i) =>
                                            i === index ? {
                                              ...seqItem,
                                              content: {
                                                ...seqItem.content,
                                                useVariations: e.target.checked,
                                                variations: e.target.checked ? [''] : undefined,
                                                text: e.target.checked ? undefined : seqItem.content.text
                                              }
                                            } : seqItem
                                          );
                                          setFormData(prev => ({
                                            ...prev,
                                            messageContent: { sequence: newSequence }
                                          }));
                                        }}
                                        className="rounded text-blue-600 focus:ring-blue-500"
                                      />
                                      <label htmlFor={`useVariations-${index}`} className="text-sm font-medium text-gray-700">
                                        Usar variações de texto
                                      </label>
                                    </div>

                                    {item.content.useVariations ? (
                                      /* Modo variações */
                                      <div className="space-y-2">
                                        <label className="block text-sm font-medium text-gray-700">
                                          Variações de texto
                                        </label>
                                        {(item.content.variations || ['']).map((variation: string, varIndex: number) => (
                                          <div key={varIndex} className="flex gap-2">
                                            <div className="flex-1">
                                              <textarea
                                                placeholder={`Variação ${varIndex + 1}... Use variáveis como {{nome}}, {{email}}, {{telefone}}, {{categoria}}, {{observacoes}}`}
                                                value={variation}
                                                onChange={(e) => {
                                                  const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                                  const newSequence = currentSequence.map((seqItem, i) => {
                                                    if (i === index) {
                                                      const newVariations = [...(seqItem.content.variations || [])];
                                                      newVariations[varIndex] = e.target.value;
                                                      return {
                                                        ...seqItem,
                                                        content: { ...seqItem.content, variations: newVariations }
                                                      };
                                                    }
                                                    return seqItem;
                                                  });
                                                  setFormData(prev => ({
                                                    ...prev,
                                                    messageContent: { sequence: newSequence }
                                                  }));
                                                }}
                                                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                                                rows={2}
                                              />
                                            </div>
                                            {(item.content.variations || []).length > 1 && (
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                                  const newSequence = currentSequence.map((seqItem, i) => {
                                                    if (i === index) {
                                                      const newVariations = [...(seqItem.content.variations || [])];
                                                      newVariations.splice(varIndex, 1);
                                                      return {
                                                        ...seqItem,
                                                        content: { ...seqItem.content, variations: newVariations }
                                                      };
                                                    }
                                                    return seqItem;
                                                  });
                                                  setFormData(prev => ({
                                                    ...prev,
                                                    messageContent: { sequence: newSequence }
                                                  }));
                                                }}
                                                className="px-2 py-1 text-red-600 hover:text-red-800"
                                                title="Remover variação"
                                              >
                                                ✕
                                              </button>
                                            )}
                                          </div>
                                        ))}
                                        <button
                                          type="button"
                                          onClick={() => {
                                            const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                            const newSequence = currentSequence.map((seqItem, i) => {
                                              if (i === index) {
                                                const newVariations = [...(seqItem.content.variations || []), ''];
                                                return {
                                                  ...seqItem,
                                                  content: { ...seqItem.content, variations: newVariations }
                                                };
                                              }
                                              return seqItem;
                                            });
                                            setFormData(prev => ({
                                              ...prev,
                                              messageContent: { sequence: newSequence }
                                            }));
                                          }}
                                          className="px-3 py-1 bg-blue-100 text-blue-600 text-sm rounded hover:bg-blue-200 flex items-center gap-1"
                                        >
                                          <span>+</span>
                                          Nova variação
                                        </button>
                                      </div>
                                    ) : (
                                      /* Modo texto único */
                                      <div>
                                        <textarea
                                          placeholder="Digite sua mensagem... Use variáveis como {{nome}}, {{email}}, {{telefone}}, {{categoria}}, {{observacoes}}"
                                          value={item.content.text || ''}
                                          onChange={(e) => {
                                            const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                            const newSequence = currentSequence.map((seqItem, i) =>
                                              i === index ? { ...seqItem, content: { ...seqItem.content, text: e.target.value } } : seqItem
                                            );
                                            setFormData(prev => ({
                                              ...prev,
                                              messageContent: { sequence: newSequence }
                                            }));
                                          }}
                                          className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                                          rows={3}
                                        />
                                      </div>
                                    )}

                                    <div className="flex flex-wrap gap-1">
                                      <span className="text-xs text-gray-500">Variáveis disponíveis:</span>
                                      {['{{nome}}', '{{email}}', '{{telefone}}', '{{categoria}}', '{{observacoes}}'].map((variable) => (
                                        <button
                                          key={variable}
                                          type="button"
                                          onClick={() => {
                                            const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                            if (item.content.useVariations) {
                                              // Adicionar à primeira variação vazia ou criar nova
                                              const variations = item.content.variations || [''];
                                              let targetIndex = variations.findIndex(v => !v.trim());
                                              if (targetIndex === -1) targetIndex = 0;

                                              const newSequence = currentSequence.map((seqItem, i) => {
                                                if (i === index) {
                                                  const newVariations = [...variations];
                                                  newVariations[targetIndex] = (newVariations[targetIndex] || '') + variable;
                                                  return {
                                                    ...seqItem,
                                                    content: { ...seqItem.content, variations: newVariations }
                                                  };
                                                }
                                                return seqItem;
                                              });
                                              setFormData(prev => ({
                                                ...prev,
                                                messageContent: { sequence: newSequence }
                                              }));
                                            } else {
                                              // Adicionar ao texto único
                                              const currentText = currentSequence[index]?.content?.text || '';
                                              const newSequence = currentSequence.map((seqItem, i) =>
                                                i === index ? { ...seqItem, content: { ...seqItem.content, text: currentText + variable } } : seqItem
                                              );
                                              setFormData(prev => ({
                                                ...prev,
                                                messageContent: { sequence: newSequence }
                                              }));
                                            }
                                          }}
                                          className="px-2 py-1 bg-blue-100 text-blue-600 text-xs rounded hover:bg-blue-200"
                                        >
                                          {variable}
                                        </button>
                                      ))}
                                    </div>
                                  </div>
                                )}

                                {item.type === 'openai' && (
                                  <div className="space-y-4">
                                    <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
                                      <div className="flex items-center gap-2 mb-2">
                                        <span className="text-blue-600 font-medium">🤖 OpenAI</span>
                                      </div>
                                      <p className="text-sm text-blue-600">
                                        Configure os parâmetros para gerar mensagens personalizadas usando inteligência artificial
                                      </p>
                                    </div>

                                    <div>
                                      <label className="block text-sm font-medium text-gray-700 mb-1">
                                        Modelo *
                                      </label>
                                      <input
                                        type="text"
                                        placeholder="Digite o modelo da OpenAI (ex: gpt-3.5-turbo)"
                                        value={item.content.model || ''}
                                        onChange={(e) => {
                                          const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                          const newSequence = currentSequence.map((seqItem, i) =>
                                            i === index ? {
                                              ...seqItem,
                                              content: { ...seqItem.content, model: e.target.value }
                                            } : seqItem
                                          );
                                          setFormData(prev => ({
                                            ...prev,
                                            messageContent: { sequence: newSequence }
                                          }));
                                        }}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                                      />
                                      <div className="mt-2">
                                        <p className="text-xs text-gray-500 mb-1">Modelos sugeridos:</p>
                                        <div className="flex flex-wrap gap-1">
                                          {['gpt-3.5-turbo', 'gpt-4', 'gpt-4-turbo', 'gpt-4o', 'gpt-4o-mini'].map((model) => (
                                            <button
                                              key={model}
                                              type="button"
                                              onClick={() => {
                                                const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                                const newSequence = currentSequence.map((seqItem, i) =>
                                                  i === index ? {
                                                    ...seqItem,
                                                    content: { ...seqItem.content, model: model }
                                                  } : seqItem
                                                );
                                                setFormData(prev => ({
                                                  ...prev,
                                                  messageContent: { sequence: newSequence }
                                                }));
                                              }}
                                              className="px-2 py-1 bg-gray-100 text-gray-700 text-xs rounded hover:bg-gray-200 border border-gray-300"
                                            >
                                              {model}
                                            </button>
                                          ))}
                                        </div>
                                      </div>
                                    </div>

                                    <div>
                                      <label className="block text-sm font-medium text-gray-700 mb-1">
                                        Prompt do Sistema *
                                      </label>
                                      <textarea
                                        placeholder="Ex: Você é um assistente virtual especializado em vendas. Responda de forma profissional e persuasiva..."
                                        value={item.content.system || ''}
                                        onChange={(e) => {
                                          const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                          const newSequence = currentSequence.map((seqItem, i) =>
                                            i === index ? {
                                              ...seqItem,
                                              content: { ...seqItem.content, system: e.target.value }
                                            } : seqItem
                                          );
                                          setFormData(prev => ({
                                            ...prev,
                                            messageContent: { sequence: newSequence }
                                          }));
                                        }}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                                        rows={3}
                                      />
                                      <p className="text-xs text-gray-500 mt-1">
                                        Define como a IA deve se comportar e responder
                                      </p>
                                    </div>

                                    <div>
                                      <label className="block text-sm font-medium text-gray-700 mb-1">
                                        Prompt do Usuário *
                                      </label>
                                      <textarea
                                        placeholder="Ex: Crie uma mensagem de vendas personalizada para {{nome}}, que tem interesse em {{categoria}}. Use variáveis como {{nome}}, {{email}}, {{telefone}}, {{categoria}}, {{observacoes}}"
                                        value={item.content.user || ''}
                                        onChange={(e) => {
                                          const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                          const newSequence = currentSequence.map((seqItem, i) =>
                                            i === index ? {
                                              ...seqItem,
                                              content: { ...seqItem.content, user: e.target.value }
                                            } : seqItem
                                          );
                                          setFormData(prev => ({
                                            ...prev,
                                            messageContent: { sequence: newSequence }
                                          }));
                                        }}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                                        rows={4}
                                      />
                                      <div className="flex flex-wrap gap-1 mt-2">
                                        <span className="text-xs text-gray-500">Variáveis disponíveis:</span>
                                        {['{{nome}}', '{{email}}', '{{telefone}}', '{{categoria}}', '{{observacoes}}'].map((variable) => (
                                          <button
                                            key={variable}
                                            type="button"
                                            onClick={() => {
                                              const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                              const currentUser = currentSequence[index]?.content?.user || '';
                                              const newSequence = currentSequence.map((seqItem, i) =>
                                                i === index ? {
                                                  ...seqItem,
                                                  content: { ...seqItem.content, user: currentUser + variable }
                                                } : seqItem
                                              );
                                              setFormData(prev => ({
                                                ...prev,
                                                messageContent: { sequence: newSequence }
                                              }));
                                            }}
                                            className="px-2 py-1 bg-green-100 text-green-600 text-xs rounded hover:bg-green-200"
                                          >
                                            {variable}
                                          </button>
                                        ))}
                                      </div>
                                      <p className="text-xs text-gray-500 mt-1">
                                        A IA usará este prompt junto com os dados do contato para gerar a mensagem
                                      </p>
                                    </div>
                                  </div>
                                )}

                                {item.type === 'groq' && (
                                  <div className="space-y-4">
                                    <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4">
                                      <div className="flex items-center gap-2 mb-2">
                                        <span className="text-yellow-600 font-medium">⚡ Groq AI</span>
                                      </div>
                                      <p className="text-sm text-yellow-600">
                                        Configure os parâmetros para gerar mensagens personalizadas usando Groq AI com velocidade ultra-rápida
                                      </p>
                                    </div>

                                    <div>
                                      <label className="block text-sm font-medium text-gray-700 mb-1">
                                        Modelo *
                                      </label>
                                      <input
                                        type="text"
                                        placeholder="Digite o modelo do Groq (ex: llama-3.1-8b-instant)"
                                        value={item.content.model || ''}
                                        onChange={(e) => {
                                          const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                          const newSequence = currentSequence.map((seqItem, i) =>
                                            i === index ? {
                                              ...seqItem,
                                              content: { ...seqItem.content, model: e.target.value }
                                            } : seqItem
                                          );
                                          setFormData(prev => ({
                                            ...prev,
                                            messageContent: { sequence: newSequence }
                                          }));
                                        }}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                                      />
                                      <div className="mt-2">
                                        <p className="text-xs text-gray-500 mb-1">Modelos sugeridos:</p>
                                        <div className="flex flex-wrap gap-1">
                                          {['llama-3.1-8b-instant', 'llama-3.1-70b-versatile', 'llama-3.2-11b-text-preview', 'mixtral-8x7b-32768', 'gemma2-9b-it'].map((model) => (
                                            <button
                                              key={model}
                                              type="button"
                                              onClick={() => {
                                                const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                                const newSequence = currentSequence.map((seqItem, i) =>
                                                  i === index ? {
                                                    ...seqItem,
                                                    content: { ...seqItem.content, model: model }
                                                  } : seqItem
                                                );
                                                setFormData(prev => ({
                                                  ...prev,
                                                  messageContent: { sequence: newSequence }
                                                }));
                                              }}
                                              className="px-2 py-1 bg-yellow-100 text-yellow-700 text-xs rounded hover:bg-yellow-200 border border-yellow-300"
                                            >
                                              {model}
                                            </button>
                                          ))}
                                        </div>
                                      </div>
                                    </div>

                                    <div>
                                      <label className="block text-sm font-medium text-gray-700 mb-1">
                                        Prompt do Sistema *
                                      </label>
                                      <textarea
                                        placeholder="Ex: Você é um assistente virtual especializado em vendas. Responda de forma profissional e persuasiva..."
                                        value={item.content.system || ''}
                                        onChange={(e) => {
                                          const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                          const newSequence = currentSequence.map((seqItem, i) =>
                                            i === index ? {
                                              ...seqItem,
                                              content: { ...seqItem.content, system: e.target.value }
                                            } : seqItem
                                          );
                                          setFormData(prev => ({
                                            ...prev,
                                            messageContent: { sequence: newSequence }
                                          }));
                                        }}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                                        rows={3}
                                      />
                                      <p className="text-xs text-gray-500 mt-1">
                                        Define como a IA deve se comportar e responder
                                      </p>
                                    </div>

                                    <div>
                                      <label className="block text-sm font-medium text-gray-700 mb-1">
                                        Prompt do Usuário *
                                      </label>
                                      <textarea
                                        placeholder="Ex: Crie uma mensagem de vendas personalizada para {{nome}}, que tem interesse em {{categoria}}. Use variáveis como {{nome}}, {{email}}, {{telefone}}, {{categoria}}, {{observacoes}}"
                                        value={item.content.user || ''}
                                        onChange={(e) => {
                                          const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                          const newSequence = currentSequence.map((seqItem, i) =>
                                            i === index ? {
                                              ...seqItem,
                                              content: { ...seqItem.content, user: e.target.value }
                                            } : seqItem
                                          );
                                          setFormData(prev => ({
                                            ...prev,
                                            messageContent: { sequence: newSequence }
                                          }));
                                        }}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                                        rows={4}
                                      />
                                      <div className="flex flex-wrap gap-1 mt-2">
                                        <span className="text-xs text-gray-500">Variáveis disponíveis:</span>
                                        {['{{nome}}', '{{email}}', '{{telefone}}', '{{categoria}}', '{{observacoes}}'].map((variable) => (
                                          <button
                                            key={variable}
                                            type="button"
                                            onClick={() => {
                                              const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                              const currentUser = currentSequence[index]?.content?.user || '';
                                              const newSequence = currentSequence.map((seqItem, i) =>
                                                i === index ? {
                                                  ...seqItem,
                                                  content: { ...seqItem.content, user: currentUser + variable }
                                                } : seqItem
                                              );
                                              setFormData(prev => ({
                                                ...prev,
                                                messageContent: { sequence: newSequence }
                                              }));
                                            }}
                                            className="px-2 py-1 bg-orange-100 text-orange-600 text-xs rounded hover:bg-orange-200"
                                          >
                                            {variable}
                                          </button>
                                        ))}
                                      </div>
                                      <p className="text-xs text-gray-500 mt-1">
                                        A IA usará este prompt junto com os dados do contato para gerar a mensagem
                                      </p>
                                    </div>
                                  </div>
                                )}

                                {(item.type === 'openrouter' || item.type === 'omnirouter') && (
                                  <div className="space-y-4">
                                    <div className={`border rounded-lg p-4 ${
                                      item.type === 'openrouter'
                                        ? 'bg-indigo-50 border-indigo-200'
                                        : 'bg-teal-50 border-teal-200'
                                    }`}>
                                      <div className="flex items-center gap-2 mb-1">
                                        <span className={`font-semibold ${
                                          item.type === 'openrouter' ? 'text-indigo-800' : 'text-teal-800'
                                        }`}>
                                          {item.type === 'openrouter' ? '🌐 OpenRouter AI' : '🧭 OmniRouter AI'}
                                        </span>
                                      </div>
                                      <p className={`text-xs ${
                                        item.type === 'openrouter' ? 'text-indigo-700' : 'text-teal-700'
                                      }`}>
                                        {item.type === 'openrouter'
                                          ? 'Gere mensagens personalizadas usando Claude, Gemini, DeepSeek, Llama ou GPT via OpenRouter.'
                                          : 'Roteamento inteligente multi-LLM com failover automático via OmniRouter.'}
                                      </p>
                                    </div>

                                    <div>
                                      <label className="block text-sm font-medium text-gray-700 mb-1">
                                        Modelo *
                                      </label>
                                      <input
                                        type="text"
                                        placeholder={
                                          item.type === 'openrouter'
                                            ? 'Ex: openai/gpt-4o-mini, anthropic/claude-3.5-sonnet, google/gemini-2.5-flash'
                                            : 'Ex: auto, auto/best-coding, openai/gpt-4o-mini, anthropic/claude-3.5-sonnet'
                                        }
                                        value={item.content.model || ''}
                                        onChange={(e) => {
                                          const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                          const newSequence = currentSequence.map((seqItem, i) =>
                                            i === index ? {
                                              ...seqItem,
                                              content: { ...seqItem.content, model: e.target.value }
                                            } : seqItem
                                          );
                                          setFormData(prev => ({
                                            ...prev,
                                            messageContent: { sequence: newSequence }
                                          }));
                                        }}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                      />
                                      <div className="mt-2">
                                        <p className="text-xs text-gray-500 mb-1">Modelos sugeridos:</p>
                                        <div className="flex flex-wrap gap-1">
                                          {(item.type === 'openrouter'
                                            ? [
                                                'openai/gpt-4o-mini',
                                                'openai/gpt-4o',
                                                'anthropic/claude-3.5-sonnet',
                                                'google/gemini-2.5-flash',
                                                'deepseek/deepseek-chat',
                                                'meta-llama/llama-3.3-70b-instruct'
                                              ]
                                            : [
                                                'auto',
                                                'openai/gpt-4o-mini',
                                                'openai/gpt-4o',
                                                'anthropic/claude-3.5-sonnet',
                                                'google/gemini-2.5-flash',
                                                'deepseek/deepseek-chat'
                                              ]
                                          ).map((model) => (
                                            <button
                                              key={model}
                                              type="button"
                                              onClick={() => {
                                                const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                                const newSequence = currentSequence.map((seqItem, i) =>
                                                  i === index ? {
                                                    ...seqItem,
                                                    content: { ...seqItem.content, model }
                                                  } : seqItem
                                                );
                                                setFormData(prev => ({
                                                  ...prev,
                                                  messageContent: { sequence: newSequence }
                                                }));
                                              }}
                                              className="px-2 py-1 bg-indigo-50 text-indigo-800 text-xs rounded hover:bg-indigo-100 border border-indigo-200"
                                            >
                                              {model}
                                            </button>
                                          ))}
                                        </div>
                                      </div>
                                    </div>

                                    <div>
                                      <label className="block text-sm font-medium text-gray-700 mb-1">
                                        Prompt do Sistema *
                                      </label>
                                      <textarea
                                        placeholder="Ex: Você é um especialista em atendimento consultivo no WhatsApp. Escreva mensagens curtas, humanas e diretas..."
                                        value={item.content.system || ''}
                                        onChange={(e) => {
                                          const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                          const newSequence = currentSequence.map((seqItem, i) =>
                                            i === index ? {
                                              ...seqItem,
                                              content: { ...seqItem.content, system: e.target.value }
                                            } : seqItem
                                          );
                                          setFormData(prev => ({
                                            ...prev,
                                            messageContent: { sequence: newSequence }
                                          }));
                                        }}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                        rows={3}
                                      />
                                    </div>

                                    <div>
                                      <label className="block text-sm font-medium text-gray-700 mb-1">
                                        Prompt do Usuário *
                                      </label>
                                      <textarea
                                        placeholder="Ex: Crie uma mensagem personalizada para {{nome}} ({{telefone}})..."
                                        value={item.content.user || ''}
                                        onChange={(e) => {
                                          const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                          const newSequence = currentSequence.map((seqItem, i) =>
                                            i === index ? {
                                              ...seqItem,
                                              content: { ...seqItem.content, user: e.target.value }
                                            } : seqItem
                                          );
                                          setFormData(prev => ({
                                            ...prev,
                                            messageContent: { sequence: newSequence }
                                          }));
                                        }}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                        rows={4}
                                      />
                                      <div className="flex flex-wrap gap-1 mt-2">
                                        <span className="text-xs text-gray-500">Variáveis disponíveis:</span>
                                        {['{{nome}}', '{{email}}', '{{telefone}}', '{{categoria}}', '{{observacoes}}'].map((variable) => (
                                          <button
                                            key={variable}
                                            type="button"
                                            onClick={() => {
                                              const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                              const currentUser = currentSequence[index]?.content?.user || '';
                                              const newSequence = currentSequence.map((seqItem, i) =>
                                                i === index ? {
                                                  ...seqItem,
                                                  content: { ...seqItem.content, user: currentUser + variable }
                                                } : seqItem
                                              );
                                              setFormData(prev => ({
                                                ...prev,
                                                messageContent: { sequence: newSequence }
                                              }));
                                            }}
                                            className="px-2 py-1 bg-indigo-100 text-indigo-700 text-xs rounded hover:bg-indigo-200"
                                          >
                                            {variable}
                                          </button>
                                        ))}
                                      </div>
                                    </div>
                                  </div>
                                )}

                                {['image', 'video', 'audio', 'document'].includes(item.type) && (
                                  <div className="space-y-3">
                                    {/* Bloco de Cabeçalho (Header) para Mídia */}
                                    {['image', 'video', 'document'].includes(item.type) && (
                                      <div className="rounded-lg border border-blue-200 bg-blue-50/50 p-3 space-y-1.5">
                                        <div className="flex items-center justify-between">
                                          <label className="block text-xs font-semibold text-blue-900">
                                            📌 Cabeçalho / Header da Mídia (opcional — aparece em destaque no topo)
                                          </label>
                                          {item.content.headerText && (
                                            <button
                                              type="button"
                                              onClick={() => {
                                                const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                                const newSequence = currentSequence.map((seqItem, i) =>
                                                  i === index ? { ...seqItem, content: { ...seqItem.content, headerText: '' } } : seqItem
                                                );
                                                setFormData(prev => ({ ...prev, messageContent: { sequence: newSequence } }));
                                              }}
                                              className="text-xs text-red-600 hover:text-red-800"
                                            >
                                              Limpar
                                            </button>
                                          )}
                                        </div>
                                        <input
                                          type="text"
                                          placeholder="Digite o cabeçalho para acompanhar a mídia (ex: 🔥 Confira {{nome}}!)"
                                          value={item.content.headerText || ''}
                                          onChange={(e) => {
                                            const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                            const newSequence = currentSequence.map((seqItem, i) =>
                                              i === index ? { ...seqItem, content: { ...seqItem.content, headerText: e.target.value } } : seqItem
                                            );
                                            setFormData(prev => ({ ...prev, messageContent: { sequence: newSequence } }));
                                          }}
                                          className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                                        />
                                        <div className="flex flex-wrap gap-1">
                                          <span className="text-xs text-gray-500">Variáveis no cabeçalho:</span>
                                          {['{{nome}}', '{{telefone}}'].map((variable) => (
                                            <button
                                              key={variable}
                                              type="button"
                                              onClick={() => {
                                                const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                                const curH = currentSequence[index]?.content?.headerText || '';
                                                const newSequence = currentSequence.map((seqItem, i) =>
                                                  i === index ? { ...seqItem, content: { ...seqItem.content, headerText: curH + variable } } : seqItem
                                                );
                                                setFormData(prev => ({ ...prev, messageContent: { sequence: newSequence } }));
                                              }}
                                              className="px-2 py-0.5 bg-blue-100 text-blue-700 text-xs rounded hover:bg-blue-200"
                                            >
                                              {variable}
                                            </button>
                                          ))}
                                        </div>
                                      </div>
                                    )}

                                    <div className="flex items-center justify-between">
                                      <label className="block text-sm font-medium text-gray-700">
                                        Arquivo
                                      </label>
                                      <label className="flex items-center gap-2">
                                        <input
                                          type="checkbox"
                                          checked={item.content.useMediaVariations || false}
                                          onChange={(e) => {
                                            const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                            const newSequence = currentSequence.map((seqItem, i) => {
                                              if (i === index) {
                                                return {
                                                  ...seqItem,
                                                  content: {
                                                    ...seqItem.content,
                                                    useMediaVariations: e.target.checked,
                                                    mediaVariations: e.target.checked ? Array.from({ length: 4 }, () => ({ url: '', caption: '', fileName: '' })) : undefined,
                                                    // Limpar URL principal quando ativar variações
                                                    url: e.target.checked ? '' : seqItem.content.url
                                                  }
                                                };
                                              }
                                              return seqItem;
                                            });
                                            setFormData(prev => ({
                                              ...prev,
                                              messageContent: { sequence: newSequence }
                                            }));
                                          }}
                                          className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                                        />
                                        <span className="text-sm text-gray-600">Usar Variações</span>
                                      </label>
                                    </div>

                                    {item.content.useMediaVariations ? (
                                      // Grid horizontal de 4 variações
                                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                                        {Array.from({ length: 4 }, (_, varIndex) => {
                                          const mediaVariations = item.content.mediaVariations || [];
                                          const variation = mediaVariations[varIndex] || { url: '', caption: '', fileName: '' };
                                          const hasFile = variation.url;

                                          return (
                                            <div key={varIndex} className="space-y-2">
                                              {/* Header da variação */}
                                              <div className="flex items-center justify-between">
                                                <span className="text-xs font-medium text-gray-600">
                                                  {varIndex === 0 ? 'Principal' : `Var. ${varIndex + 1}`}
                                                </span>
                                                {hasFile && varIndex > 0 && (
                                                  <button
                                                    type="button"
                                                    onClick={() => {
                                                      const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                                      const newSequence = currentSequence.map((seqItem, i) => {
                                                        if (i === index) {
                                                          const newVariations = [...(seqItem.content.mediaVariations || [])];
                                                          newVariations[varIndex] = { url: '', caption: '', fileName: '' };
                                                          return {
                                                            ...seqItem,
                                                            content: { ...seqItem.content, mediaVariations: newVariations }
                                                          };
                                                        }
                                                        return seqItem;
                                                      });
                                                      setFormData(prev => ({
                                                        ...prev,
                                                        messageContent: { sequence: newSequence }
                                                      }));
                                                    }}
                                                    className="text-red-500 hover:text-red-700 text-xs p-0.5"
                                                    title="Remover"
                                                  >
                                                    ✕
                                                  </button>
                                                )}
                                              </div>

                                              {/* Preview quadrado */}
                                              <div className="aspect-square border-2 border-dashed border-gray-300 rounded-lg overflow-hidden bg-gray-50">
                                                {!hasFile ? (
                                                  <>
                                                    <input
                                                      type="file"
                                                      id={`file-upload-${index}-${varIndex}`}
                                                      className="hidden"
                                                      accept={
                                                        item.type === 'image' ? 'image/*' :
                                                        item.type === 'video' ? 'video/*' :
                                                        item.type === 'audio' ? 'audio/*' :
                                                        'application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/plain,application/zip'
                                                      }
                                                      onChange={(e) => {
                                                        const file = e.target.files?.[0];
                                                        if (file) {
                                                          handleFileUpload(file, index, varIndex);
                                                        }
                                                      }}
                                                      disabled={uploadingFiles[`${index}-${varIndex}`]}
                                                    />
                                                    <label
                                                      htmlFor={`file-upload-${index}-${varIndex}`}
                                                      className={`w-full h-full flex flex-col items-center justify-center cursor-pointer transition-colors hover:border-blue-400 hover:bg-blue-50 ${
                                                        uploadingFiles[`${index}-${varIndex}`]
                                                          ? 'cursor-not-allowed bg-gray-100 text-gray-400'
                                                          : 'text-gray-500 hover:text-blue-600'
                                                      }`}
                                                    >
                                                      {uploadingFiles[`${index}-${varIndex}`] ? (
                                                        <div className="flex flex-col items-center gap-1">
                                                          <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-600"></div>
                                                          <span className="text-xs">Enviando</span>
                                                        </div>
                                                      ) : (
                                                        <div className="flex flex-col items-center gap-1">
                                                          <div className="text-2xl">
                                                            {item.type === 'image' && '🖼️'}
                                                            {item.type === 'video' && '🎥'}
                                                            {item.type === 'audio' && '🎵'}
                                                            {item.type === 'document' && '📄'}
                                                          </div>
                                                          <span className="text-xs text-center">
                                                            Fazer upload
                                                          </span>
                                                        </div>
                                                      )}
                                                    </label>
                                                  </>
                                                ) : (
                                                  <div className="w-full h-full relative group">
                                                    {item.type === 'image' && (
                                                      <img
                                                        src={variation.url}
                                                        alt={`Variação ${varIndex + 1}`}
                                                        className="w-full h-full object-cover"
                                                      />
                                                    )}

                                                    {item.type === 'video' && (
                                                      <div className="w-full h-full relative">
                                                        <video
                                                          src={variation.url}
                                                          className="w-full h-full object-cover"
                                                          muted
                                                        />
                                                        <div className="absolute inset-0 bg-black bg-opacity-20 flex items-center justify-center">
                                                          <div className="bg-white bg-opacity-90 p-1 rounded-full">
                                                            <svg className="w-4 h-4 text-gray-800" fill="currentColor" viewBox="0 0 24 24">
                                                              <path d="M8 5v14l11-7z"/>
                                                            </svg>
                                                          </div>
                                                        </div>
                                                      </div>
                                                    )}

                                                    {item.type === 'audio' && (
                                                      <div className="w-full h-full bg-gradient-to-br from-green-100 to-green-200 flex flex-col items-center justify-center">
                                                        <div className="text-3xl mb-1">🎵</div>
                                                        <div className="text-xs text-center text-gray-700 px-1">
                                                          Áudio
                                                        </div>
                                                      </div>
                                                    )}

                                                    {item.type === 'document' && (
                                                      <div className="w-full h-full bg-gradient-to-br from-blue-100 to-blue-200 flex flex-col items-center justify-center p-2">
                                                        <div className="text-3xl mb-1">📄</div>
                                                        <div className="text-xs text-center text-gray-700 truncate w-full">
                                                          {variation.fileName || 'Documento'}
                                                        </div>
                                                      </div>
                                                    )}

                                                    {/* Overlay de ações */}
                                                    <div className="absolute inset-0 bg-black bg-opacity-0 group-hover:bg-opacity-10 transition-all duration-200 flex items-center justify-center opacity-0 group-hover:opacity-100">
                                                      <a
                                                        href={variation.url}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        className="bg-white bg-opacity-90 px-2 py-1 rounded text-xs font-medium"
                                                      >
                                                        Ver
                                                      </a>
                                                    </div>
                                                  </div>
                                                )}
                                              </div>

                                              {/* Campo de legenda para imagem e vídeo */}
                                              {hasFile && ['image', 'video'].includes(item.type) && (
                                                <input
                                                  type="text"
                                                  placeholder="Legenda..."
                                                  value={variation.caption || ''}
                                                  onChange={(e) => {
                                                    const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                                    const newSequence = currentSequence.map((seqItem, i) => {
                                                      if (i === index) {
                                                        const newVariations = [...(seqItem.content.mediaVariations || [])];
                                                        // Garantir que o array tenha o tamanho necessário
                                                        while (newVariations.length <= varIndex) {
                                                          newVariations.push({ url: '', caption: '', fileName: '' });
                                                        }
                                                        newVariations[varIndex] = { ...newVariations[varIndex], caption: e.target.value };
                                                        return {
                                                          ...seqItem,
                                                          content: { ...seqItem.content, mediaVariations: newVariations }
                                                        };
                                                      }
                                                      return seqItem;
                                                    });
                                                    setFormData(prev => ({
                                                      ...prev,
                                                      messageContent: { sequence: newSequence }
                                                    }));
                                                  }}
                                                  className="w-full px-2 py-1 border border-gray-300 rounded text-xs focus:outline-none focus:ring-1 focus:ring-blue-500"
                                                />
                                              )}

                                              {/* Nome do arquivo para não-imagens */}
                                              {hasFile && !['image', 'video'].includes(item.type) && (
                                                <div className="text-xs text-gray-600 truncate" title={variation.fileName}>
                                                  {variation.fileName || 'Arquivo'}
                                                </div>
                                              )}
                                            </div>
                                          );
                                        })}
                                      </div>
                                    ) : (
                                      // Interface original de arquivo único
                                      <>
                                        {!item.content.url ? (
                                          <div className="flex items-center gap-3">
                                            <input
                                              type="file"
                                              id={`file-upload-${index}`}
                                              className="hidden"
                                              accept={
                                                item.type === 'image' ? 'image/*' :
                                                item.type === 'video' ? 'video/*' :
                                                item.type === 'audio' ? 'audio/*' :
                                                'application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/plain,application/zip'
                                              }
                                              onChange={(e) => {
                                                const file = e.target.files?.[0];
                                                if (file) {
                                                  handleFileUpload(file, index);
                                                }
                                              }}
                                              disabled={uploadingFiles[index]}
                                            />
                                            <label
                                              htmlFor={`file-upload-${index}`}
                                              className={`flex-1 cursor-pointer px-4 py-8 border-2 border-dashed border-gray-300 rounded-lg text-center text-sm font-medium transition-colors hover:border-blue-400 hover:bg-blue-50 ${
                                                uploadingFiles[index]
                                                  ? 'bg-gray-100 text-gray-400 cursor-not-allowed border-gray-200'
                                                  : 'bg-white text-gray-700'
                                              }`}
                                            >
                                              {uploadingFiles[index] ? (
                                                <div className="flex flex-col items-center gap-2">
                                                  <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-blue-600"></div>
                                                  <span>Enviando arquivo...</span>
                                                </div>
                                              ) : (
                                                <div className="flex flex-col items-center gap-2">
                                                  <div className="text-2xl">📁</div>
                                                  <span>Clique para fazer upload do arquivo</span>
                                                  <span className="text-xs text-gray-500">
                                                    {item.type === 'image' && 'Imagens: JPG, PNG, GIF, WebP'}
                                                    {item.type === 'video' && 'Vídeos: MP4, AVI, MOV, WMV, MKV'}
                                                    {item.type === 'audio' && 'Áudios: MP3, WAV, OGG, AAC, M4A'}
                                                    {item.type === 'document' && 'Documentos: PDF, DOC, XLS, TXT, ZIP'}
                                                  </span>
                                                </div>
                                              )}
                                            </label>
                                          </div>
                                        ) : (
                                          <div className="border border-gray-200 rounded-lg p-3 bg-gray-50">
                                            <div className="flex items-center justify-between">
                                              <div className="flex items-center gap-3">
                                                {item.type === 'image' && (
                                                  <img
                                                    src={item.content.url}
                                                    alt="Preview"
                                                    className="w-12 h-12 object-cover rounded"
                                                  />
                                                )}
                                                {item.type !== 'image' && (
                                                  <div className="w-12 h-12 bg-blue-100 rounded flex items-center justify-center text-2xl">
                                                    {getFileIcon(fileInfos[index]?.type || item.type)}
                                                  </div>
                                                )}
                                                <div className="flex-1 min-w-0">
                                                  <div className="text-sm font-medium text-gray-900 truncate">
                                                    {fileInfos[index]?.name || 'Arquivo carregado'}
                                                  </div>
                                                  <div className="text-xs text-gray-500">
                                                    {fileInfos[index]?.size ? formatFileSize(fileInfos[index].size) : ''}
                                                  </div>
                                                </div>
                                              </div>
                                              <button
                                                type="button"
                                                onClick={() => handleRemoveFile(index)}
                                                className="text-red-600 hover:text-red-800 p-1"
                                                title="Remover arquivo"
                                              >
                                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                                </svg>
                                              </button>
                                            </div>
                                          </div>
                                        )}
                                      </>
                                    )}

                                    {['image', 'video', 'document'].includes(item.type) && !item.content.useMediaVariations && (
                                      <div className="space-y-2">
                                        <input
                                          type="text"
                                          placeholder="Legenda (opcional) - Use variáveis como {{nome}}, {{telefone}}, etc."
                                          value={item.content.caption || ''}
                                          onChange={(e) => {
                                            const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                            const newSequence = currentSequence.map((seqItem, i) =>
                                              i === index ? {
                                                ...seqItem,
                                                content: { ...seqItem.content, caption: e.target.value }
                                              } : seqItem
                                            );
                                            setFormData(prev => ({
                                              ...prev,
                                              messageContent: { sequence: newSequence }
                                            }));
                                          }}
                                          className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                                        />
                                        <div className="flex flex-wrap gap-1">
                                          <span className="text-xs text-gray-500">Variáveis:</span>
                                          {['{{nome}}', '{{telefone}}', '{{categoria}}'].map((variable) => (
                                            <button
                                              key={variable}
                                              type="button"
                                              onClick={() => {
                                                const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                                const currentCaption = currentSequence[index]?.content?.caption || '';
                                                const newSequence = currentSequence.map((seqItem, i) =>
                                                  i === index ? {
                                                    ...seqItem,
                                                    content: { ...seqItem.content, caption: currentCaption + variable }
                                                  } : seqItem
                                                );
                                                setFormData(prev => ({
                                                  ...prev,
                                                  messageContent: { sequence: newSequence }
                                                }));
                                              }}
                                              className="px-2 py-1 bg-blue-100 text-blue-600 text-xs rounded hover:bg-blue-200"
                                            >
                                              {variable}
                                            </button>
                                          ))}
                                        </div>
                                      </div>
                                    )}

                                    {item.type === 'document' && !item.content.useMediaVariations && (
                                      <input
                                        type="text"
                                        placeholder="Nome do arquivo (opcional)"
                                        value={item.content.fileName || ''}
                                        onChange={(e) => {
                                          const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                          const newSequence = currentSequence.map((seqItem, i) =>
                                            i === index ? {
                                              ...seqItem,
                                              content: { ...seqItem.content, fileName: e.target.value }
                                            } : seqItem
                                          );
                                          setFormData(prev => ({
                                            ...prev,
                                            messageContent: { sequence: newSequence }
                                          }));
                                        }}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                                      />
                                    )}
                                  </div>
                                )}

                                {item.type === 'wait' && (
                                  <div className="space-y-3">
                                    <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4">
                                      <div className="flex items-start gap-3">
                                        <span className="text-2xl">⏱️</span>
                                        <div className="flex-1">
                                          <h4 className="text-sm font-medium text-yellow-900 mb-2">
                                            Tempo de Espera
                                          </h4>
                                          <p className="text-xs text-yellow-700 mb-3">
                                            Aguarda um tempo antes de enviar a próxima mensagem
                                          </p>
                                          <div className="flex items-center gap-2">
                                            <input
                                              type="number"
                                              min="1"
                                              max="3600"
                                              value={item.content.waitTime || 30}
                                              onChange={(e) => {
                                                const currentSequence = ('sequence' in formData.messageContent) ? formData.messageContent.sequence : [];
                                                const newSequence = currentSequence.map((seqItem, i) =>
                                                  i === index ? {
                                                    ...seqItem,
                                                    content: { waitTime: parseInt(e.target.value) || 30 }
                                                  } : seqItem
                                                );
                                                setFormData(prev => ({
                                                  ...prev,
                                                  messageContent: { sequence: newSequence }
                                                }));
                                              }}
                                              className="w-24 px-3 py-2 border border-yellow-300 rounded-md focus:outline-none focus:ring-2 focus:ring-yellow-500 bg-white"
                                            />
                                            <span className="text-sm text-yellow-700">segundos</span>
                                          </div>
                                          <p className="text-xs text-yellow-600 mt-2">
                                            Mínimo: 1 segundo | Máximo: 3600 segundos (1 hora)
                                          </p>
                                        </div>
                                      </div>
                                    </div>
                                  </div>
                                )}
                              </div>
                            </div>
                          ))}

                          {(!('sequence' in formData.messageContent) || formData.messageContent.sequence.length === 0) && (
                            <div className="text-center py-12 text-gray-500 bg-gray-50 rounded-lg border-2 border-dashed border-gray-300">
                              <div className="text-4xl mb-4">📝</div>
                              <p className="text-lg font-medium">Nenhuma mensagem na sequência</p>
                              <p className="text-sm">Clique em "Adicionar Mensagem" para começar a criar sua campanha.</p>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  <aside className="lg:col-span-2 xl:col-span-1">
                    <div className="mx-auto w-fit xl:sticky xl:top-4 rounded-2xl border border-emerald-200 bg-emerald-50 p-3 shadow-sm">
                      <p className="mb-2 text-center text-xs font-medium text-emerald-900">Prévia da sequência</p>
                      <div className="mb-3 max-h-56 space-y-2 overflow-y-auto rounded-lg border border-emerald-100 bg-white p-2">
                        {numberedSequencePreview('sequence' in formData.messageContent ? formData.messageContent.sequence : []).map(({ item, index, messageNumber }) => item.type === 'wait' ? <div key={index} className="rounded bg-amber-50 px-2 py-1 text-center text-[11px] text-amber-800">Intervalo antes da próxima mensagem · {item.content?.waitTime || 30}s</div> : <div key={index} className="rounded border border-slate-200 p-2 text-[11px]"><strong>Mensagem {messageNumber}</strong>{(compositionForPreview(item).headerText || compositionForPreview(item).title) && <p className="mt-1 font-bold text-slate-900 line-clamp-1">📌 {compositionForPreview(item).headerText || compositionForPreview(item).title}</p>}<p className="mt-0.5 line-clamp-2 text-slate-600">{compositionForPreview(item).text || 'Composição sem texto'}</p><p className="mt-1 font-mono text-[10px] text-slate-500">{technicalPreview(item).route} · {technicalPreview(item).label} · presença {technicalPreview(item).delay}ms</p></div>)}
                      </div>
                      <UazapiPhonePreview composition={compositionForPreview((('sequence' in formData.messageContent ? formData.messageContent.sequence : []).find(item => item.type !== 'wait')))} onReorderButtons={(from, to) => {
                        const sequence = ('sequence' in formData.messageContent ? formData.messageContent.sequence : []);
                        const itemIndex = sequence.findIndex(item => item.type === 'uazapi');
                        if (itemIndex < 0) return;
                        const composition = sequence[itemIndex].content.composition || sequence[itemIndex].content;
                        const buttons = [...(composition.buttons || [])]; const [button] = buttons.splice(from, 1); buttons.splice(to, 0, button);
                        const updated = sequence.map((item, index) => index === itemIndex ? { ...item, content: { ...item.content, composition: { ...composition, buttons } } } : item);
                        setFormData(prev => ({ ...prev, messageContent: { sequence: updated } }));
                      }} />
                    </div>
                  </aside>
                </div>

                <div className={`grid grid-cols-1 ${editingCampaignId ? 'lg:grid-cols-3' : 'lg:grid-cols-2'} gap-4 pt-8 border-t border-gray-200`}>
                  <button
                    type="button"
                    onClick={() => { setShowCreateModal(false); setEditingCampaignId(null); resetForm(); }}
                    className="w-full px-6 py-3 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition-colors font-medium"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    className="w-full px-6 py-3 bg-gradient-to-r from-blue-600 to-purple-600 text-white rounded-lg hover:from-blue-700 hover:to-purple-700 transition-all font-medium shadow-lg"
                  >
                    {formData.sendMode === 'draft'
                      ? (editingCampaignId ? 'Salvar Rascunho' : 'Salvar como Rascunho')
                      : formData.sendMode === 'scheduled'
                        ? (editingCampaignId ? 'Salvar Agendamento' : 'Agendar Campanha')
                        : (editingCampaignId ? 'Salvar e Retomar' : 'Criar Campanha')}
                  </button>
                  {editingCampaignId && (
                    <button
                      type="button"
                      onClick={(e) => handleCreateCampaign(e as unknown as React.FormEvent, true)}
                      className="w-full px-6 py-3 bg-gradient-to-r from-orange-500 to-amber-600 text-white rounded-lg hover:from-orange-600 hover:to-amber-700 transition-all font-medium shadow-lg flex items-center justify-center gap-2"
                      title="Salva todas as alterações e reinicia o envio de todos os contatos (manuais + listas) desde o início"
                    >
                      🔄 Salvar e Iniciar do Zero
                    </button>
                  )}
                </div>
              </form>
            </div>
          </div>
          </Portal>
        )}

        {/* Modal de Dinamômetro da Campanha */}
        <CampaignDynoModal
          campaignId={dynoCampaignId}
          isOpen={showDynoModal}
          onClose={() => setShowDynoModal(false)}
        />

        {/* Modal de Relatórios */}
        {showReportModal && (
          <Portal>
            <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center backdrop-blur-sm" style={{ zIndex: 9999 }}>
            <div className="bg-white rounded-lg shadow-xl max-w-4xl w-full mx-4 max-h-[90vh] overflow-y-auto relative"
                 style={{ zIndex: 1000 }}>
              <div className="flex justify-between items-center p-6 border-b">
                <div className="flex items-center gap-3">
                  <h3 className="text-lg font-medium text-gray-900">Relatório da Campanha</h3>
                  <button
                    onClick={handleRefreshReport}
                    disabled={reportLoading}
                    className="flex items-center gap-2 px-3 py-1 bg-blue-100 text-blue-600 text-sm rounded-md hover:bg-blue-200 disabled:opacity-50 disabled:cursor-not-allowed"
                    title="Atualizar relatório"
                  >
                    <svg className={`w-4 h-4 ${reportLoading ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                    </svg>
                    {reportLoading ? 'Atualizando...' : 'Atualizar'}
                  </button>
                </div>
                <button
                  onClick={() => setShowReportModal(false)}
                  className="text-gray-400 hover:text-gray-600"
                >
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>

              <div className="p-6">
                {reportLoading ? (
                  <div className="flex items-center justify-center py-12">
                    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
                    <span className="ml-2 text-gray-600">Carregando relatório...</span>
                  </div>
                ) : reportData ? (
                  <div className="space-y-6">
                    {/* Informações da Campanha */}
                    <div className="bg-gray-50 rounded-lg p-4">
                      <h4 className="text-lg font-semibold text-gray-900 mb-3">{reportData.campaign.nome}</h4>
                      <div className="grid grid-cols-2 md:grid-cols-3 gap-4 text-sm">
                        <div>
                          <span className="font-medium text-gray-700">Status:</span>
                          <span className={`ml-2 inline-flex items-center px-2 py-1 rounded-full text-xs font-medium ${getStatusColor(reportData.campaign.status)}`}>
                            {getStatusText(reportData.campaign.status)}
                          </span>
                        </div>
                        <div>
                          <span className="font-medium text-gray-700">Criado por:</span>
                          <span className="ml-2 text-gray-900">
                            {reportData.campaign.createdByName || 'N/A'}
                          </span>
                        </div>
                        <div>
                          <span className="font-medium text-gray-700">Data de Criação:</span>
                          <span className="ml-2 text-gray-900">{new Date(reportData.campaign.criadoEm).toLocaleString('pt-BR')}</span>
                        </div>
                        <div>
                          <span className="font-medium text-gray-700">Data de Início:</span>
                          <span className="ml-2 text-gray-900">
                            {reportData.campaign.startedAt ? new Date(reportData.campaign.startedAt).toLocaleString('pt-BR') : 'N/A'}
                          </span>
                        </div>
                        <div>
                          <span className="font-medium text-gray-700">Data de Conclusão:</span>
                          <span className="ml-2 text-gray-900">
                            {reportData.campaign.completedAt ? new Date(reportData.campaign.completedAt).toLocaleString('pt-BR') : 'N/A'}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Estatísticas */}
                    <div>
                      <h4 className="text-lg font-semibold text-gray-900 mb-3">Estatísticas de Envio</h4>
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                        <div className="bg-blue-50 rounded-lg p-4 text-center">
                          <div className="text-2xl font-bold text-blue-600">{reportData.stats.total}</div>
                          <div className="text-sm text-blue-800">Total de Contatos</div>
                        </div>
                        <div className="bg-green-50 rounded-lg p-4 text-center">
                          <div className="text-2xl font-bold text-green-600">{reportData.stats.sent}</div>
                          <div className="text-sm text-green-800">Mensagens Enviadas</div>
                        </div>
                        <div className="bg-red-50 rounded-lg p-4 text-center">
                          <div className="text-2xl font-bold text-red-600">{reportData.stats.failed}</div>
                          <div className="text-sm text-red-800">Mensagens Falharam</div>
                        </div>
                        <div className="bg-yellow-50 rounded-lg p-4 text-center">
                          <div className="text-2xl font-bold text-yellow-600">{reportData.stats.pending}</div>
                          <div className="text-sm text-yellow-800">Mensagens Pendentes</div>
                        </div>
                      </div>
                    </div>

                    {/* Mensagens por Sessão */}
                    {Object.keys(reportData.messagesBySession).length > 0 && (
                      <div>
                        <h4 className="text-lg font-semibold text-gray-900 mb-3">Distribuição por Sessão</h4>
                        <div className="bg-white border rounded-lg overflow-hidden">
                          <table className="min-w-full divide-y divide-gray-200">
                            <thead className="bg-gray-50">
                              <tr>
                                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Sessão</th>
                                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Total</th>
                                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Enviadas</th>
                                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Falharam</th>
                              </tr>
                            </thead>
                            <tbody className="bg-white divide-y divide-gray-200">
                              {Object.entries(reportData.messagesBySession).map(([sessionName, sessionData]) => {
                                const messages = (sessionData as any).messages || [];
                                return (
                                  <tr key={sessionName}>
                                    <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-900">{sessionName}</td>
                                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">{messages.length}</td>
                                    <td className="px-6 py-4 whitespace-nowrap text-sm text-green-600">
                                      {messages.filter((m: any) => m.status === 'SENT').length}
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap text-sm text-red-600">
                                      {messages.filter((m: any) => m.status === 'FAILED').length}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}

                    {/* Mensagens Detalhadas */}
                    <div>
                      <div className="flex justify-between items-center mb-3">
                        <h4 className="text-lg font-semibold text-gray-900">Detalhes das Mensagens</h4>
                        <button
                          onClick={handleDownloadReport}
                          className="px-4 py-2 bg-green-600 text-white text-sm rounded-md hover:bg-green-700"
                        >
                          📊 Download CSV
                        </button>
                      </div>

                      {(() => {
                        const messages = reportData.campaign.messages || [];
                        const totalPages = Math.ceil(messages.length / reportItemsPerPage);
                        const startIndex = (reportCurrentPage - 1) * reportItemsPerPage;
                        const endIndex = startIndex + reportItemsPerPage;
                        const currentMessages = messages.slice(startIndex, endIndex);

                        return (
                          <>
                            <div className="bg-white border rounded-lg overflow-hidden overflow-visible">
                              <table className="min-w-full divide-y divide-gray-200">
                                <thead className="bg-gray-50">
                                  <tr>
                                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Nome</th>
                                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Telefone</th>
                                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Status</th>
                                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Sessão</th>
                                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Data de Envio</th>
                                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Erro</th>
                                  </tr>
                                </thead>
                                <tbody className="bg-white divide-y divide-gray-200">
                                  {currentMessages.map((message: any) => (
                                    <tr key={message.id}>
                                      <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">{message.contactName}</td>
                                      <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">{message.contactPhone}</td>
                                      <td className="px-6 py-4 whitespace-nowrap">
                                        <span className={`inline-flex items-center px-2 py-1 rounded-full text-xs font-medium ${
                                          message.status === 'SENT' ? 'bg-green-100 text-green-800' :
                                          message.status === 'FAILED' ? 'bg-red-100 text-red-800' :
                                          'bg-yellow-100 text-yellow-800'
                                        }`}>
                                          {message.status === 'SENT' ? 'Enviada' :
                                           message.status === 'FAILED' ? 'Falhou' : 'Pendente'}
                                        </span>
                                      </td>
                                      <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">{message.sessionName || 'N/A'}</td>
                                      <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                                        {message.sentAt ? new Date(message.sentAt).toLocaleString('pt-BR') : 'N/A'}
                                      </td>
                                      <td className="px-6 py-4 whitespace-nowrap">
                                        {message.errorMessage && message.errorMessage !== 'N/A' ? (
                                          (() => {
                                            const errorInfo = getErrorIcon(message.errorMessage);
                                            return errorInfo ? (
                                              <div className="group relative inline-flex items-center">
                                                <div className={`flex items-center justify-center w-8 h-8 rounded-full ${errorInfo.bgColor} cursor-help`}>
                                                  <span className="text-lg">{errorInfo.icon}</span>
                                                </div>

                                                {/* Tooltip com posicionamento inteligente */}
                                                <div className="group-hover:block hidden absolute z-[9999]">
                                                  {/* Versão à direita */}
                                                  <div className="absolute left-full top-1/2 transform -translate-y-1/2 ml-2 w-96 max-w-sm p-4 text-sm bg-gray-900 text-white rounded-lg shadow-xl border border-gray-700 group-hover/right:block hidden">
                                                    {/* Seta esquerda */}
                                                    <div className="absolute top-1/2 left-0 transform -translate-y-1/2 -translate-x-1">
                                                      <div className="w-2 h-2 bg-gray-900 border-l border-b border-gray-700 rotate-45"></div>
                                                    </div>

                                                    {/* Conteúdo */}
                                                    <div className="space-y-3">
                                                      <div className="flex items-center gap-2">
                                                        <span className={`inline-flex items-center px-2 py-1 rounded-full text-xs font-medium ${errorInfo.bgColor} ${errorInfo.color}`}>
                                                          {errorInfo.icon} {errorInfo.category}
                                                        </span>
                                                      </div>
                                                      <div className="font-semibold text-white text-sm">
                                                        Detalhes do Erro:
                                                      </div>
                                                      <div className="text-gray-200 break-all whitespace-normal text-xs leading-relaxed hyphens-auto overflow-wrap-anywhere">
                                                        {message.errorMessage}
                                                      </div>
                                                    </div>
                                                  </div>

                                                  {/* Versão à esquerda (fallback) */}
                                                  <div className="absolute right-full top-1/2 transform -translate-y-1/2 mr-2 w-96 max-w-sm p-4 text-sm bg-gray-900 text-white rounded-lg shadow-xl border border-gray-700">
                                                    {/* Seta direita */}
                                                    <div className="absolute top-1/2 right-0 transform -translate-y-1/2 translate-x-1">
                                                      <div className="w-2 h-2 bg-gray-900 border-r border-t border-gray-700 rotate-45"></div>
                                                    </div>

                                                    {/* Conteúdo */}
                                                    <div className="space-y-3">
                                                      <div className="flex items-center gap-2">
                                                        <span className={`inline-flex items-center px-2 py-1 rounded-full text-xs font-medium ${errorInfo.bgColor} ${errorInfo.color}`}>
                                                          {errorInfo.icon} {errorInfo.category}
                                                        </span>
                                                      </div>
                                                      <div className="font-semibold text-white text-sm">
                                                        Detalhes do Erro:
                                                      </div>
                                                      <div className="text-gray-200 break-all whitespace-normal text-xs leading-relaxed hyphens-auto overflow-wrap-anywhere">
                                                        {message.errorMessage}
                                                      </div>
                                                    </div>
                                                  </div>
                                                </div>
                                              </div>
                                            ) : (
                                              <span className="text-sm text-red-600">
                                                {message.errorMessage}
                                              </span>
                                            );
                                          })()
                                        ) : (
                                          <span className="text-sm text-gray-400 flex items-center justify-center">
                                            <div className="flex items-center justify-center w-8 h-8 rounded-full bg-green-100">
                                              <span className="text-lg">✅</span>
                                            </div>
                                          </span>
                                        )}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>

                              {messages.length === 0 && (
                                <div className="text-center py-8 text-gray-500">
                                  Nenhuma mensagem encontrada
                                </div>
                              )}
                            </div>

                            {/* Paginação */}
                            {totalPages > 1 && (
                              <div className="flex items-center justify-between mt-4">
                                <div className="text-sm text-gray-700">
                                  Mostrando {startIndex + 1} a {Math.min(endIndex, messages.length)} de {messages.length} mensagens
                                </div>
                                <div className="flex items-center gap-2">
                                  <button
                                    onClick={() => setReportCurrentPage(page => Math.max(page - 1, 1))}
                                    disabled={reportCurrentPage === 1}
                                    className="px-3 py-2 bg-gray-200 text-gray-700 text-sm rounded-md hover:bg-gray-300 disabled:opacity-50 disabled:cursor-not-allowed"
                                  >
                                    Anterior
                                  </button>

                                  <div className="flex items-center gap-1">
                                    {Array.from({ length: totalPages }, (_, i) => i + 1).map(pageNum => (
                                      <button
                                        key={pageNum}
                                        onClick={() => setReportCurrentPage(pageNum)}
                                        className={`px-3 py-2 text-sm rounded-md ${
                                          pageNum === reportCurrentPage
                                            ? 'bg-blue-600 text-white'
                                            : 'bg-gray-200 text-gray-700 hover:bg-gray-300'
                                        }`}
                                      >
                                        {pageNum}
                                      </button>
                                    ))}
                                  </div>

                                  <button
                                    onClick={() => setReportCurrentPage(page => Math.min(page + 1, totalPages))}
                                    disabled={reportCurrentPage === totalPages}
                                    className="px-3 py-2 bg-gray-200 text-gray-700 text-sm rounded-md hover:bg-gray-300 disabled:opacity-50 disabled:cursor-not-allowed"
                                  >
                                    Próximo
                                  </button>
                                </div>
                              </div>
                            )}
                          </>
                        );
                      })()}
                    </div>
                  </div>
                ) : (
                  <div className="text-center py-8 text-gray-500">
                    Erro ao carregar relatório
                  </div>
                )}
              </div>
            </div>
          </div>
          </Portal>
        )}
      </div>
    </>
  );
}
