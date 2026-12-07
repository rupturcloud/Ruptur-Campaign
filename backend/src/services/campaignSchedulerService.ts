import { uazapiService } from './uazapiService';
import { PrismaClient } from '@prisma/client';
import { sendMessage, checkContactExists } from './wahaApiService';
import { sendMessageViaEvolution, checkContactExistsEvolution } from './evolutionMessageService';
import { sendMessageViaQuepasa, checkContactExistsQuepasa } from './quepasaMessageService';
import { ContactService } from './contactService';
import { openaiService } from './openaiService';
import { groqService } from './groqService';
import { openrouterService } from './openrouterService';
import { omnirouterService } from './omnirouterService';
import { websocketService } from './websocketService';
import { automationService, TriggerType } from './automationService';
import { sessionBreaker, retryBudget, decideOnFailure } from './dispatchGuard';
import { fleetIntegrationService } from './fleetIntegrationService';
import { buildPhoneSearchVariants } from './whatsappTarget';

const prisma = new PrismaClient();

class CampaignSchedulerService {
  private isRunning = false;
  private intervalId: NodeJS.Timeout | null = null;
  private campaignSessionIndexes: Map<string, number> = new Map(); // Rastrear índice atual de cada campanha

  start() {
    if (this.isRunning) {
      console.log('Campaign scheduler already running');
      return;
    }

    console.log('Starting campaign scheduler...');
    this.isRunning = true;

    // Verificar campanhas a cada 30 segundos
    this.intervalId = setInterval(async () => {
      await this.processCampaigns();
    }, 30000);

    // Executar imediatamente também
    this.processCampaigns();
  }

  stop() {
    if (!this.isRunning) {
      return;
    }

    console.log('Stopping campaign scheduler...');
    this.isRunning = false;

    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  private async processCampaigns() {
    try {
      // Buscar campanhas que devem ser iniciadas (apenas agendadas cujo horário já chegou)
      const campaignsToStart = await prisma.campaign.findMany({
        where: {
          status: 'PENDING',
          startImmediately: false,
          scheduledFor: { lte: new Date() }
        },
        include: {
          session: true
        }
      });

      for (const campaign of campaignsToStart) {
        await this.startCampaign(campaign);
      }

      // Buscar campanhas interativas agendadas que devem ser disparadas
      const interactiveCampaignsToDispatch = await prisma.interactiveCampaign.findMany({
        where: {
          status: 'SCHEDULED',
          scheduledDate: {
            lte: new Date(),
            gte: new Date(Date.now() - 60000) // Apenas últimos 60 segundos para evitar reprocessamento
          }
        }
      });

      for (const interactiveCampaign of interactiveCampaignsToDispatch) {
        await this.dispatchInteractiveCampaign(interactiveCampaign);
      }

      // Recuperar mensagens presas em PROCESSING há mais de 5 minutos (evitar zumbis em caso de reinicialização/queda de container)
      try {
        const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);
        const stuckMessages = await prisma.campaignMessage.updateMany({
          where: {
            status: "PROCESSING",
            atualizadoEm: { lt: fiveMinutesAgo }
          },
          data: {
            status: "PENDING"
          }
        });
        if (stuckMessages.count > 0) {
          console.log(`♻️ [Zombie Recovery] Recuperadas ${stuckMessages.count} mensagens presas em PROCESSING -> PENDING`);
        }
      } catch (recoveryErr) {
        console.error("Erro ao recuperar mensagens zumbi:", recoveryErr);
      }

      // Processar campanhas em execução
      const runningCampaigns = await prisma.campaign.findMany({
        where: { status: 'RUNNING' },
        include: {
          session: true,
          messages: {
            where: { status: 'PENDING' }, // Only PENDING, not PROCESSING to avoid duplicates
            orderBy: [{ priority: 'asc' }, { criadoEm: 'asc' }], // Respeita a ordem de prioridade das listas
            take: 1 // Processar uma mensagem por vez
          }
        }
      });

      for (const campaign of runningCampaigns) {
        if (campaign.messages.length > 0) {
          await this.processNextMessage(campaign, campaign.messages[0]);
        } else {
          // Verificar se todas as mensagens foram processadas (excluindo PROCESSING e PENDING)
          const activeCount = await prisma.campaignMessage.count({
            where: {
              campaignId: campaign.id,
              status: { in: ['PENDING', 'PROCESSING'] }
            }
          });

          if (activeCount === 0) {
            await this.completeCampaign(campaign.id);
          }
        }
      }
    } catch (error) {
      console.error('Error processing campaigns:', error);
    }
  }

  // Função para obter próxima sessão de forma sequencial (round-robin) com Circuit Breaker ativo
  private async getNextSequentialSession(campaignId: string, sessionNames: string[]): Promise<{name: string, provider: string} | null> {
    try {
      // Buscar sessões ativas no banco
      const activeSessions = await prisma.whatsAppSession.findMany({
        where: {
          name: { in: sessionNames },
          status: 'WORKING'
        },
        select: {
          name: true,
          status: true,
          provider: true
        },
        orderBy: {
          name: 'asc' // Ordenar para manter consistência
        }
      });

      // Fallback para nomes legados (ex.: uazapi1980_69bc1a56 -> 1980_69bc1a56)
      if (activeSessions.length < sessionNames.length) {
        const matchedNames = new Set(activeSessions.map(s => s.name));
        for (const rawName of sessionNames) {
          if (matchedNames.has(rawName)) continue;
          const base = String(rawName || '').replace(/^uazapi/i, '').replace(/_[0-9a-f]{8}$/i, '');
          if (!base) continue;
          const fallbackSession = await prisma.whatsAppSession.findFirst({
            where: {
              status: 'WORKING',
              OR: [
                { name: { contains: base } },
                { displayName: base }
              ]
            },
            select: { name: true, status: true, provider: true }
          });
          if (fallbackSession && !matchedNames.has(fallbackSession.name)) {
            activeSessions.push(fallbackSession);
            matchedNames.add(fallbackSession.name);
          }
        }
      }

      if (activeSessions.length === 0) {
        console.log(`❌ Nenhuma sessão ativa encontrada das selecionadas: ${sessionNames.join(', ')}`);
        return null;
      }

      // Filtrar sessões saudáveis pelo Circuit Breaker (ignora instâncias com circuito ABERTO)
      const healthySessions = activeSessions.filter(s => sessionBreaker.canUse(s.name));

      if (healthySessions.length === 0) {
        console.log(`🛑 [Circuit Breaker] Todas as sessões ativas estão em quarentena de corte de ignição: ${sessionNames.join(', ')}`);
        return null;
      }

      // Obter índice atual da campanha (ou inicializar em 0)
      const currentIndex = this.campaignSessionIndexes.get(campaignId) || 0;

      // Selecionar sessão baseada no índice atual entre as saudáveis
      const selectedSession = healthySessions[currentIndex % healthySessions.length];

      // Incrementar índice para próxima mensagem
      this.campaignSessionIndexes.set(campaignId, currentIndex + 1);

      console.log(`🔄 Sessão sequencial: ${selectedSession.name} (${selectedSession.provider}) (índice ${currentIndex + 1}/${healthySessions.length} - saudáveis: ${healthySessions.map(s => `${s.name}(${s.provider})`).join(', ')})`);

      return {
        name: selectedSession.name,
        provider: selectedSession.provider || 'WAHA'
      };
    } catch (error) {
      console.error('Erro ao buscar sessões ativas:', error);
      return null;
    }
  }

  private async startCampaign(campaign: any) {
    try {
      console.log(`Starting campaign: ${campaign.nome}`);

      await prisma.campaign.update({
        where: { id: campaign.id },
        data: {
          status: 'RUNNING',
          startedAt: new Date()
        }
      });

      try {
        const sessionNames = campaign.sessionNames ? JSON.parse(campaign.sessionNames) : [campaign.sessionName].filter(Boolean);
        await fleetIntegrationService.notifyCampaignLock('start', campaign.id, sessionNames, [], campaign.tenantId || 'default');
      } catch (e) {
        console.warn('Erro ao notificar início no aquecedor:', e);
      }

      // Notificar via WebSocket o início da campanha
      if (campaign.tenantId && websocketService.isInitialized) {
        await websocketService.notifyTenant(campaign.tenantId, {
          title: 'Campanha Iniciada',
          message: `A campanha "${campaign.nome}" foi iniciada com sucesso.`,
          type: 'CAMPAIGN',
          data: { campaignId: campaign.id, campaignName: campaign.nome, status: 'RUNNING' }
        });
      }
    } catch (error) {
      console.error(`Error starting campaign ${campaign.id}:`, error);
      await prisma.campaign.update({
        where: { id: campaign.id },
        data: { status: 'FAILED' }
      });

      // Notificar falha via WebSocket
      if (campaign.tenantId && websocketService.isInitialized) {
        await websocketService.notifyTenant(campaign.tenantId, {
          title: 'Erro na Campanha',
          message: `Erro ao iniciar a campanha "${campaign.nome}".`,
          type: 'ERROR',
          data: { campaignId: campaign.id, campaignName: campaign.nome, status: 'FAILED' }
        });
      }
    }
  }

  private async processNextMessage(campaign: any, message: any) {
    let selectedSessionInfo: {name: string, provider: string} | null = null;
    let selectedVariationInfo: string | null = null;

    try {
      // IMMEDIATELY mark message as PROCESSING to prevent duplicate processing
      console.log(`🔄 Marking message ${message.id} as PROCESSING to prevent duplication`);
      await prisma.campaignMessage.update({
        where: { id: message.id },
        data: { status: 'PROCESSING' }
      });

      // Obter sessões disponíveis para esta campanha
      const sessionNames = campaign.sessionNames ? JSON.parse(campaign.sessionNames) : [campaign.sessionName];

      // Escolher próxima sessão de forma sequencial (round-robin)
      selectedSessionInfo = await this.getNextSequentialSession(campaign.id, sessionNames);

      if (!selectedSessionInfo) {
        console.log(`❌ Nenhuma sessão ativa disponível para a campanha ${campaign.id}. Pausando campanha.`);
        await prisma.campaign.update({
          where: { id: campaign.id },
          data: { status: 'PAUSED' }
        });
        // Revert message status back to PENDING since we couldn't process it
        await prisma.campaignMessage.update({
          where: { id: message.id },
          data: { status: 'PENDING' }
        });
        return;
      }

      const { name: selectedSession, provider } = selectedSessionInfo;
      console.log(`🚀 Distribuição sequencial - Usando sessão: ${selectedSession} (${provider}) para mensagem ${message.id}`);

      // Buscar dados completos da sessão para obter o token QuePasa (se aplicável)
      let sessionToken: string | undefined;
      if (provider === 'QUEPASA') {
        const sessionData = await prisma.whatsAppSession.findUnique({
          where: { name: selectedSession },
          select: { quepasaToken: true }
        });
        sessionToken = sessionData?.quepasaToken || undefined;
        console.log(`🔑 Token QuePasa ${sessionToken ? 'encontrado' : 'não encontrado'} para sessão ${selectedSession}`);
      }

      // Aplicar delay randomizado
      if (campaign.randomDelay > 0) {
        const randomDelay = Math.floor(Math.random() * campaign.randomDelay * 1000);
        console.log(`Applying random delay of ${randomDelay}ms for message ${message.id}`);
        await new Promise(resolve => setTimeout(resolve, randomDelay));
      }

      console.log(`🔍 DEBUGGING - Message ${message.id} for contact ${message.contactId}`);

      // Preparar conteúdo da mensagem e selecionar variações ANTES dos outros processamentos
      const messageContent = JSON.parse(campaign.messageContent);
      console.log(`🔍 MESSAGE CONTENT:`, messageContent);

      // Primeiro selecionar variação aleatória se houver
      const variationResult = this.selectRandomVariation(messageContent);
      const contentWithSelectedVariation = variationResult.processedContent;
      selectedVariationInfo = variationResult.variationInfo;

      // VERIFICAR SE ESTE CONTATO/TELEFONE JÁ FOI PROCESSADO NESTA CAMPANHA (preservando @lid distinto de telefone)
      const phoneVariants = buildPhoneSearchVariants(message.contactPhone);
      const alreadyProcessed = await prisma.campaignMessage.findFirst({
        where: {
          campaignId: campaign.id,
          OR: [
            ...(message.contactId ? [{ contactId: message.contactId }] : []),
            { contactPhone: { in: phoneVariants } }
          ],
          status: 'SENT'
        }
      });

      if (alreadyProcessed) {
        console.log(`🚫 CONTATO JÁ PROCESSADO: ContactId ${message.contactId} já foi enviado na campanha ${campaign.id} (mensagem ${alreadyProcessed.id}). Pulando mensagem ${message.id}.`);

        // Marcar esta mensagem como pulada
        await prisma.campaignMessage.update({
          where: { id: message.id },
          data: {
            status: 'FAILED',
            errorMessage: `Contato já processado nesta campanha (mensagem ${alreadyProcessed.id})`,
            sessionName: selectedSession,
            selectedVariation: selectedVariationInfo
          }
        });

        return; // Pular este envio
      }

      // Buscar dados do contato para variáveis dinâmicas diretamente do banco
      let contact: any = null;
      if (message.contactId) {
        contact = await prisma.contact.findUnique({
          where: { id: message.contactId },
          include: { categoria: true }
        });
      }
      if (!contact) {
        contact = {
          id: message.contactId || null,
          nome: message.contactName || '',
          telefone: message.contactPhone || '',
          email: '',
          observacoes: '',
          categoria: null
        };
      }

      console.log(`🔍 CONTACT FOUND:`, { id: contact.id, nome: contact.nome, telefone: contact.telefone });

      // Aplicar variáveis dinâmicas em todo o conteúdo
      const processedContent = this.processVariables(contentWithSelectedVariation, contact);

      console.log(`🔍 PROCESSED CONTENT:`, processedContent);

      // Verificar se o número existe no WhatsApp antes de enviar usando provedor correto
      let contactCheck: any = { exists: false };

      try {
        if (provider === 'UAZAPI') {
          contactCheck = await uazapiService.checkContact(selectedSession, message.contactPhone, campaign.tenantId);
        } else if (provider === 'EVOLUTION') {
          contactCheck = await checkContactExistsEvolution(selectedSession, message.contactPhone);
        } else if (provider === 'QUEPASA') {
          contactCheck = await checkContactExistsQuepasa(selectedSession, message.contactPhone, sessionToken);
        } else {
          contactCheck = await checkContactExists(selectedSession, message.contactPhone);
        }
      } catch (checkErr: any) {
        const errorMsg = checkErr?.message || String(checkErr);
        const attempts = retryBudget.get(message.id);
        const decision = decideOnFailure(errorMsg, 'CHECK', campaign.messageType, attempts);

        if (decision.strike) {
          const opened = sessionBreaker.recordFailure(selectedSession, errorMsg);
          if (opened) {
            console.warn(`🚨 [Circuit Breaker] Sessão ${selectedSession} ABERTA após falhas consecutivas na checagem (${errorMsg})`);
          }
        }

        if (decision.requeue) {
          const nextAttempt = retryBudget.consume(message.id);
          console.warn(`♻️ [Lead Protegido] Checagem de contato falhou por infraestrutura na sessão ${selectedSession} (${errorMsg}). Re-enfileirando mensagem ${message.id} (tentativa ${nextAttempt}).`);
          await prisma.campaignMessage.update({
            where: { id: message.id },
            data: {
              status: 'PENDING',
              errorMessage: `Re-enfileirada: erro temporário na checagem via ${selectedSession} (${errorMsg})`
            }
          });
          return;
        }

        // Falha definitiva
        console.error(`❌ [Checagem Falhou] Falha irrecuperável na checagem para ${message.contactPhone}: ${errorMsg}`);
        retryBudget.clear(message.id);
        await prisma.campaignMessage.update({
          where: { id: message.id },
          data: {
            status: 'FAILED',
            errorMessage: `Erro na checagem: ${errorMsg}`,
            selectedVariation: selectedVariationInfo
          }
        });
        await prisma.campaign.update({
          where: { id: campaign.id },
          data: { failedCount: { increment: 1 } }
        });
        return;
      }

      if (!contactCheck.exists) {
        console.log(`❌ Contact ${message.contactPhone} does not exist on WhatsApp (${provider}). Skipping message.`);

        retryBudget.clear(message.id);
        // Marcar como falha por número inexistente
        await prisma.campaignMessage.update({
          where: { id: message.id },
          data: {
            status: 'FAILED',
            errorMessage: `Número não existe no WhatsApp (${provider})`,
            selectedVariation: selectedVariationInfo
          }
        });

        // Atualizar contador de falhas
        await prisma.campaign.update({
          where: { id: campaign.id },
          data: {
            failedCount: { increment: 1 }
          }
        });

        return;
      }

      if (provider === 'UAZAPI') {
        const resolvedDigits = contactCheck.resolvedPhone;
        const resolvedTarget = resolvedDigits || contactCheck.validPhone || message.contactPhone;
        if (resolvedDigits && resolvedDigits !== message.contactPhone) {
          await prisma.campaignMessage.update({
            where: { id: message.id },
            data: { contactPhone: resolvedDigits }
          }).catch(() => {});
          if (message.contactId) {
            await prisma.contact.updateMany({
              where: { id: message.contactId },
              data: { telefone: resolvedDigits }
            }).catch(() => {});
          }
        }
        console.log(`✅ Contact ${message.contactPhone} exists on UAZAPI. Using target: ${contactCheck.validPhone || resolvedTarget}`);
      } else if (provider === 'EVOLUTION') {
        console.log(`✅ Contact ${message.contactPhone} exists on Evolution. Using validated phone: ${contactCheck.validPhone}`);
      } else if (provider === 'QUEPASA') {
        console.log(`✅ Contact ${message.contactPhone} exists on Quepasa. Using validated phone: ${contactCheck.validPhone}`);
      } else {
        console.log(`✅ Contact ${message.contactPhone} exists on WAHA. Using chatId: ${contactCheck.chatId}`);
      }

      // Enviar mensagem usando o provedor correto
      let result: any;
      if (provider === 'UAZAPI') {
        result = await this.sendMessageViaUazapi(selectedSession, contactCheck.validPhone || message.contactPhone, campaign.messageType, processedContent, contact, campaign.tenantId);
      } else if (provider === 'EVOLUTION') {
        result = await this.sendMessageViaEvolution(
          selectedSession,
          contactCheck.validPhone || message.contactPhone,
          campaign.messageType,
          processedContent,
          contact,
          campaign.tenantId
        );
      } else if (provider === 'QUEPASA') {
        result = await this.sendMessageViaQuepasa(
          selectedSession,
          contactCheck.validPhone || message.contactPhone,
          campaign.messageType,
          processedContent,
          contact,
          campaign.tenantId,
          sessionToken
        );
      } else {
        result = await this.sendMessageViaWaha(
          selectedSession,
          message.contactPhone,
          campaign.messageType,
          processedContent,
          contactCheck.chatId,
          contact,
          campaign.tenantId
        );
      }

      if (result.success) {
        // Sucesso fecha o circuit breaker e limpa orçamento de retry
        sessionBreaker.recordSuccess(selectedSession);
        retryBudget.clear(message.id);

        // Atualizar status da mensagem e limpar qualquer erro transitório anterior
        await prisma.campaignMessage.update({
          where: { id: message.id },
          data: {
            status: 'SENT',
            sentAt: new Date(),
            errorMessage: null,
            messageId: result.messageId,
            sessionName: selectedSession, // Registrar qual sessão foi usada
            selectedVariation: selectedVariationInfo // Registrar qual variação foi selecionada
          }
        });

        // Atualizar contador da campanha
        await prisma.campaign.update({
          where: { id: campaign.id },
          data: {
            sentCount: { increment: 1 }
          }
        });

        console.log(`Message sent successfully to ${message.contactPhone}`);
      } else {
        const errorMsg = result.error || 'Erro no envio';
        const attempts = retryBudget.get(message.id);
        const decision = decideOnFailure(errorMsg, 'SEND', campaign.messageType, attempts);

        if (decision.strike) {
          const opened = sessionBreaker.recordFailure(selectedSession, errorMsg);
          if (opened) {
            console.warn(`🚨 [Circuit Breaker] Sessão ${selectedSession} ABERTA após falha de envio (${errorMsg})`);
          }
        }

        if (decision.requeue) {
          const nextAttempt = retryBudget.consume(message.id);
          console.warn(`♻️ [Lead Protegido] Falha de infraestrutura no envio via ${selectedSession} (${errorMsg}). Re-enfileirando mensagem ${message.id} (tentativa ${nextAttempt}).`);
          await prisma.campaignMessage.update({
            where: { id: message.id },
            data: {
              status: 'PENDING',
              errorMessage: `Re-enfileirada: erro temporário de envio via ${selectedSession} (${errorMsg})`
            }
          });
          return;
        }

        // Falha permanente ou orçamento esgotado
        retryBudget.clear(message.id);
        await prisma.campaignMessage.update({
          where: { id: message.id },
          data: {
            status: 'FAILED',
            errorMessage: errorMsg,
            sessionName: selectedSession, // Registrar qual sessão foi tentada
            selectedVariation: selectedVariationInfo // Registrar qual variação foi selecionada
          }
        });

        // Atualizar contador de falhas
        await prisma.campaign.update({
          where: { id: campaign.id },
          data: {
            failedCount: { increment: 1 }
          }
        });

        console.error(`Failed to send message to ${message.contactPhone}: ${errorMsg}`);
      }
    } catch (error) {
      console.error(`Error processing message ${message.id}:`, error);

      const errorMsg = error instanceof Error ? error.message : 'Unknown error';
      const sessionName = selectedSessionInfo?.name;
      const attempts = retryBudget.get(message.id);
      const decision = decideOnFailure(errorMsg, 'SEND', campaign?.messageType || 'text', attempts);

      if (sessionName && decision.strike) {
        const opened = sessionBreaker.recordFailure(sessionName, errorMsg);
        if (opened) {
          console.warn(`🚨 [Circuit Breaker] Sessão ${sessionName} ABERTA após exceção (${errorMsg})`);
        }
      }

      if (decision.requeue) {
        const nextAttempt = retryBudget.consume(message.id);
        console.warn(`♻️ [Lead Protegido] Exceção de infraestrutura ao processar ${message.id}. Re-enfileirando (tentativa ${nextAttempt}).`);
        await prisma.campaignMessage.update({
          where: { id: message.id },
          data: {
            status: 'PENDING',
            errorMessage: `Re-enfileirada após exceção: ${errorMsg}`
          }
        });
        return;
      }

      retryBudget.clear(message.id);
      await prisma.campaignMessage.update({
        where: { id: message.id },
        data: {
          status: 'FAILED',
          errorMessage: errorMsg,
          sessionName: selectedSessionInfo?.name || 'N/A', // Registrar a sessão se disponível
          selectedVariation: selectedVariationInfo || null // Registrar variação se disponível
        }
      });

      await prisma.campaign.update({
        where: { id: campaign.id },
        data: {
          failedCount: { increment: 1 }
        }
      });
    }
  }

  private processVariables(content: any, contact: any): any {
    if (!content) return content;
    const contactData = contact || {};
    const nome = contactData.nome || '';
    const telefone = contactData.telefone || '';
    const email = contactData.email || '';
    const observacoes = contactData.observacoes || '';
    const categoria = contactData.categoria?.nome || contactData.categoriaNome || '';

    const replaceVariables = (text: string): string => {
      if (typeof text !== 'string') return text;

      // Substitui {{nome}}, {nome}, {{ nome }}, etc. de forma case-insensitive
      return text
        .replace(/\{\{\s*nome\s*\}\}|\{\s*nome\s*\}/gi, nome)
        .replace(/\{\{\s*telefone\s*\}\}|\{\s*telefone\s*\}/gi, telefone)
        .replace(/\{\{\s*email\s*\}\}|\{\s*email\s*\}/gi, email)
        .replace(/\{\{\s*observacoes\s*\}\}|\{\s*observacoes\s*\}/gi, observacoes)
        .replace(/\{\{\s*categoria\s*\}\}|\{\s*categoria\s*\}/gi, categoria);
    };

    const processObject = (obj: any): any => {
      if (typeof obj === 'string') {
        return replaceVariables(obj);
      } else if (Array.isArray(obj)) {
        return obj.map(item => processObject(item));
      } else if (obj && typeof obj === 'object') {
        const processed: any = {};
        for (const [key, value] of Object.entries(obj)) {
          processed[key] = processObject(value);
        }
        return processed;
      }
      return obj;
    };

    return processObject(content);
  }

  private selectRandomVariation(content: any): { processedContent: any; variationInfo: string | null } {
    console.log(`🎲 CHECKING FOR VARIATIONS:`, content);

    // Se for um objeto com useVariations ou useMediaVariations = true, selecionar uma variação aleatória
    if (content && typeof content === 'object' && (content.useVariations || content.useMediaVariations)) {
      if (content.variations && Array.isArray(content.variations) && content.variations.length > 0) {
        const randomIndex = Math.floor(Math.random() * content.variations.length);
        const selectedVariation = content.variations[randomIndex];
        const variationInfo = `Texto: Variação ${randomIndex + 1}/${content.variations.length}`;
        console.log(`🎲 TEXT VARIATION: Selecionada variação ${randomIndex + 1}/${content.variations.length}: "${selectedVariation}"`);

        return {
          processedContent: {
            ...content,
            text: selectedVariation,
            useVariations: false, // Remove flag para evitar reprocessamento
            variations: undefined // Remove variações para limpeza
          },
          variationInfo
        };
      }

      if (content.mediaVariations && Array.isArray(content.mediaVariations) && content.mediaVariations.length > 0) {
        console.log(`🎲 FOUND MEDIA VARIATIONS: ${content.mediaVariations.length} variations`);
        content.mediaVariations.forEach((variation: any, index: number) => {
          console.log(`   Variation ${index + 1}: URL="${variation.url}", Caption="${variation.caption}"`);
        });

        // Filtrar apenas variações que têm URL válida
        const validVariations = content.mediaVariations.filter((variation: any) => variation.url && variation.url.trim() !== '');
        console.log(`🎲 VALID VARIATIONS: ${validVariations.length} valid variations after filtering`);

        if (validVariations.length > 0) {
          const randomIndex = Math.floor(Math.random() * validVariations.length);
          const selectedVariation = validVariations[randomIndex];
          const originalIndex = content.mediaVariations.indexOf(selectedVariation);
          const variationInfo = `Mídia: Variação ${originalIndex + 1}/${content.mediaVariations.length}`;
          console.log(`🎲 MEDIA VARIATION: Selecionada variação ${originalIndex + 1}/${content.mediaVariations.length}:`, selectedVariation);

          return {
            processedContent: {
              ...content,
              ...selectedVariation, // Aplica url, caption, fileName da variação selecionada
              useMediaVariations: false, // Remove flag para evitar reprocessamento
              mediaVariations: undefined // Remove variações para limpeza
            },
            variationInfo
          };
        } else {
          console.log(`⚠️ NO VALID VARIATIONS FOUND: All ${content.mediaVariations.length} variations have empty URLs`);
          // Quando não há variações válidas, retornar erro em vez de continuar com URL vazia
          return {
            processedContent: {
              ...content,
              url: null, // Force null para detectar o problema
              errorMessage: 'Todas as variações têm URLs vazias'
            },
            variationInfo: 'Erro: URLs vazias nas variações'
          };
        }
      }
    }

    // Se for um objeto sequence, processar cada item da sequência
    if (content && content.sequence && Array.isArray(content.sequence)) {
      const sequenceResults = content.sequence.map((item: any) => this.selectRandomVariation(item.content));
      const variationInfos = sequenceResults.map((result: any) => result.variationInfo).filter((info: any) => info !== null);

      return {
        processedContent: {
          ...content,
          sequence: content.sequence.map((item: any, index: number) => ({
            ...item,
            content: sequenceResults[index].processedContent
          }))
        },
        variationInfo: variationInfos.length > 0 ? variationInfos.join('; ') : null
      };
    }

    // Se for um array, processar cada elemento
    if (Array.isArray(content)) {
      const arrayResults = content.map((item: any) => this.selectRandomVariation(item));
      const variationInfos = arrayResults.map((result: any) => result.variationInfo).filter((info: any) => info !== null);

      return {
        processedContent: arrayResults.map((result: any) => result.processedContent),
        variationInfo: variationInfos.length > 0 ? variationInfos.join('; ') : null
      };
    }

    // Se for objeto, processar recursivamente
    if (content && typeof content === 'object') {
      const processed: any = {};
      const variationInfos: string[] = [];

      for (const [key, value] of Object.entries(content)) {
        const result = this.selectRandomVariation(value);
        processed[key] = result.processedContent;
        if (result.variationInfo) {
          variationInfos.push(result.variationInfo);
        }
      }

      return {
        processedContent: processed,
        variationInfo: variationInfos.length > 0 ? variationInfos.join('; ') : null
      };
    }

    return {
      processedContent: content,
      variationInfo: null
    };
  }

  private formatWithHeader(text?: string, headerText?: string): string {
    const base = typeof text === 'string' ? text : '';
    const cleanHeader = typeof headerText === 'string' ? headerText.trim().replace(/^\*+|\*+$/g, '').trim() : '';
    if (!cleanHeader) return base;
    if (base.startsWith(`*${cleanHeader}*`)) return base;
    return base.trim() ? `*${cleanHeader}*\n\n${base}` : `*${cleanHeader}*`;
  }

  private async sendMessageViaUazapi(instanceName: string, phone: string, messageType: string, content: any, contactData?: any, tenantId?: string): Promise<{ success: boolean; messageId?: string; error?: string }> {
    try {
      await uazapiService.session(instanceName, tenantId);
      const sendForTenant = (name: string, number: string, payload: any) => uazapiService.send(name, number, payload, tenantId);
      let result: any;

      switch (messageType) {
        case 'uazapi':
          result = await uazapiService.sendComposition(instanceName, phone,
            this.processVariables(content.composition || content, contactData || {}), tenantId);
          break;
        case 'text':
          result = await sendForTenant(instanceName, phone, { text: this.formatWithHeader(content.text, content.headerText), headerText: content.headerText });
          break;

        case 'image':
          result = await sendForTenant(instanceName, phone, {
            image: { url: content.url },
            caption: this.formatWithHeader(content.caption || '', content.headerText),
            headerText: content.headerText,
            fileName: 'imagem.png'
          });
          break;

        case 'video':
          result = await sendForTenant(instanceName, phone, {
            video: { url: content.url },
            caption: this.formatWithHeader(content.caption || '', content.headerText),
            headerText: content.headerText,
            fileName: 'video.mp4'
          });
          break;

        case 'audio':
          result = await sendForTenant(instanceName, phone, {
            audio: { url: content.url },
            fileName: 'audio.ogg'
          });
          break;

        case 'document':
          result = await sendForTenant(instanceName, phone, {
            document: { url: content.url },
            fileName: content.fileName || 'documento.pdf',
            caption: this.formatWithHeader(content.caption || '', content.headerText),
            headerText: content.headerText
          });
          break;

        case 'openai':
          // Gerar mensagem usando OpenAI
          console.log('🤖 Gerando mensagem com OpenAI (Uazapi)...', content);

          const openaiResult = await openaiService.generateMessage(content, contactData, tenantId);

          if (!openaiResult.success) {
            throw new Error(`OpenAI error: ${openaiResult.error}`);
          }

          console.log('✅ Mensagem gerada pela OpenAI (Uazapi):', openaiResult.message);

          // Enviar a mensagem gerada como texto
          result = await sendForTenant(instanceName, phone, { text: openaiResult.message });
          break;

        case 'groq':
          // Gerar mensagem usando Groq
          console.log('⚡ Gerando mensagem com Groq (Uazapi)...', content);

          const groqResult = await groqService.generateMessage(content, contactData, tenantId);

          if (!groqResult.success) {
            throw new Error(`Groq error: ${groqResult.error}`);
          }

          console.log('✅ Mensagem gerada pela Groq (Uazapi):', groqResult.message);

          // Enviar a mensagem gerada como texto
          result = await sendForTenant(instanceName, phone, { text: groqResult.message });
          break;

        case 'openrouter': {
          console.log('🌐 Gerando mensagem com OpenRouter (Uazapi)...', content);
          const orResult = await openrouterService.generateMessage(content, contactData, tenantId);
          if (!orResult.success) {
            throw new Error(`OpenRouter error: ${orResult.error}`);
          }
          result = await sendForTenant(instanceName, phone, { text: orResult.message });
          break;
        }

        case 'omnirouter': {
          console.log('🧭 Gerando mensagem com OmniRouter (Uazapi)...', content);
          const omniResult = await omnirouterService.generateMessage(content, contactData, tenantId);
          if (!omniResult.success) {
            throw new Error(`OmniRouter error: ${omniResult.error}`);
          }
          result = await sendForTenant(instanceName, phone, { text: omniResult.message });
          break;
        }

        case 'sequence':
          // Para sequência, enviar todos os itens com delay entre eles
          if (!content.sequence || content.sequence.length === 0) {
            throw new Error('Sequence is empty');
          }

          let lastResult: any;
          for (let i = 0; i < content.sequence.length; i++) {
            const item = content.sequence[i];

            // Tratar tipo 'wait' como delay personalizado
            if (item.type === 'wait') {
              const waitTime = item.content?.waitTime || 30; // Default 30 segundos se não especificado
              console.log(`⏰ Aplicando espera personalizada de ${waitTime} segundos...`);
              await new Promise(resolve => setTimeout(resolve, waitTime * 1000));

              // Para o wait, consideramos como "sucesso" para continuar a sequência
              lastResult = { success: true, messageId: lastResult?.messageId };
              console.log(`✅ Espera de ${waitTime} segundos concluída`);
              continue; // Pular para próximo item da sequência
            }

            lastResult = await this.sendMessageViaUazapi(instanceName, phone, item.type, item.content, contactData, tenantId);

            if (!lastResult.success) {
              throw new Error(`Failed to send sequence item ${i + 1}: ${lastResult.error}`);
            }

            // Adicionar delay de 2-5 segundos entre mensagens da sequência para evitar spam (apenas entre mensagens reais)
            if (i < content.sequence.length - 1 && content.sequence[i + 1].type !== 'wait') {
              const sequenceDelay = Math.floor(Math.random() * 3000) + 2000; // 2-5 segundos
              await new Promise(resolve => setTimeout(resolve, sequenceDelay));
            }
          }
          result = lastResult;
          break;

        default:
          throw new Error(`Unsupported message type for Uazapi: ${messageType}`);
      }

      const messageId = result?.id || result?.messageId;
      if (!messageId) throw new Error('Nenhuma mensagem confirmada pelo Uazapi');
      return { success: true, messageId };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  private async sendMessageViaEvolution(instanceName: string, phone: string, messageType: string, content: any, contactData?: any, tenantId?: string): Promise<{ success: boolean; messageId?: string; error?: string }> {
    try {
      let result;

      switch (messageType) {
        case 'text':
          result = await sendMessageViaEvolution(instanceName, phone, { text: this.formatWithHeader(content.text, content.headerText) });
          break;

        case 'image':
          result = await sendMessageViaEvolution(instanceName, phone, {
            image: { url: content.url },
            caption: this.formatWithHeader(content.caption || '', content.headerText),
            fileName: 'imagem.png'
          });
          break;

        case 'video':
          result = await sendMessageViaEvolution(instanceName, phone, {
            video: { url: content.url },
            caption: this.formatWithHeader(content.caption || '', content.headerText),
            fileName: 'video.mp4'
          });
          break;

        case 'audio':
          result = await sendMessageViaEvolution(instanceName, phone, {
            audio: { url: content.url },
            fileName: 'audio.ogg'
          });
          break;

        case 'document':
          result = await sendMessageViaEvolution(instanceName, phone, {
            document: { url: content.url },
            fileName: content.fileName || 'documento.pdf',
            caption: this.formatWithHeader(content.caption || '', content.headerText)
          });
          break;

        case 'openai':
          // Gerar mensagem usando OpenAI
          console.log('🤖 Gerando mensagem com OpenAI (Evolution)...', content);

          const openaiResult = await openaiService.generateMessage(content, contactData, tenantId);

          if (!openaiResult.success) {
            throw new Error(`OpenAI error: ${openaiResult.error}`);
          }

          console.log('✅ Mensagem gerada pela OpenAI (Evolution):', openaiResult.message);

          // Enviar a mensagem gerada como texto
          result = await sendMessageViaEvolution(instanceName, phone, { text: openaiResult.message });
          break;

        case 'groq':
          // Gerar mensagem usando Groq
          console.log('⚡ Gerando mensagem com Groq (Evolution)...', content);

          const groqResult = await groqService.generateMessage(content, contactData, tenantId);

          if (!groqResult.success) {
            throw new Error(`Groq error: ${groqResult.error}`);
          }

          console.log('✅ Mensagem gerada pela Groq (Evolution):', groqResult.message);

          // Enviar a mensagem gerada como texto
          result = await sendMessageViaEvolution(instanceName, phone, { text: groqResult.message });
          break;

        case 'openrouter': {
          const orResult = await openrouterService.generateMessage(content, contactData, tenantId);
          if (!orResult.success) throw new Error(`OpenRouter error: ${orResult.error}`);
          result = await sendMessageViaEvolution(instanceName, phone, { text: orResult.message });
          break;
        }

        case 'omnirouter': {
          const omniResult = await omnirouterService.generateMessage(content, contactData, tenantId);
          if (!omniResult.success) throw new Error(`OmniRouter error: ${omniResult.error}`);
          result = await sendMessageViaEvolution(instanceName, phone, { text: omniResult.message });
          break;
        }

        case 'sequence':
          // Para sequência, enviar todos os itens com delay entre eles
          if (!content.sequence || content.sequence.length === 0) {
            throw new Error('Sequence is empty');
          }

          let lastResult;
          for (let i = 0; i < content.sequence.length; i++) {
            const item = content.sequence[i];

            // Tratar tipo 'wait' como delay personalizado
            if (item.type === 'wait') {
              const waitTime = item.content?.waitTime || 30; // Default 30 segundos se não especificado
              console.log(`⏰ Aplicando espera personalizada de ${waitTime} segundos...`);
              await new Promise(resolve => setTimeout(resolve, waitTime * 1000));

              // Para o wait, consideramos como "sucesso" para continuar a sequência
              lastResult = { success: true, messageId: 'wait-delay' };
              console.log(`✅ Espera de ${waitTime} segundos concluída`);
              continue; // Pular para próximo item da sequência
            }

            lastResult = await this.sendMessageViaEvolution(instanceName, phone, item.type, item.content, contactData, tenantId);

            if (!lastResult.success) {
              throw new Error(`Failed to send sequence item ${i + 1}: ${lastResult.error}`);
            }

            // Adicionar delay de 2-5 segundos entre mensagens da sequência para evitar spam (apenas entre mensagens reais)
            if (i < content.sequence.length - 1 && content.sequence[i + 1].type !== 'wait') {
              const sequenceDelay = Math.floor(Math.random() * 3000) + 2000; // 2-5 segundos
              await new Promise(resolve => setTimeout(resolve, sequenceDelay));
            }
          }
          result = lastResult;
          break;

        default:
          throw new Error(`Unsupported message type for Evolution: ${messageType}`);
      }

      return {
        success: true,
        messageId: (result as any)?.key?.id || (result as any)?.id || null
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  private async sendMessageViaQuepasa(sessionName: string, phone: string, messageType: string, content: any, contactData?: any, tenantId?: string, sessionToken?: string): Promise<{ success: boolean; messageId?: string; error?: string }> {
    try {
      let result;

      switch (messageType) {
        case 'text':
          result = await sendMessageViaQuepasa(sessionName, phone, { text: this.formatWithHeader(content.text, content.headerText) }, sessionToken);
          break;

        case 'image':
          result = await sendMessageViaQuepasa(sessionName, phone, {
            image: { url: content.url },
            caption: this.formatWithHeader(content.caption || '', content.headerText)
          }, sessionToken);
          break;

        case 'video':
          result = await sendMessageViaQuepasa(sessionName, phone, {
            video: { url: content.url },
            caption: this.formatWithHeader(content.caption || '', content.headerText)
          }, sessionToken);
          break;

        case 'audio':
          result = await sendMessageViaQuepasa(sessionName, phone, {
            audio: { url: content.url }
          }, sessionToken);
          break;

        case 'document':
          result = await sendMessageViaQuepasa(sessionName, phone, {
            document: { url: content.url },
            fileName: content.fileName || 'documento.pdf',
            caption: this.formatWithHeader(content.caption || '', content.headerText)
          }, sessionToken);
          break;

        case 'openai':
          // Gerar mensagem usando OpenAI
          console.log('🤖 Gerando mensagem com OpenAI (Quepasa)...', content);

          const openaiResult = await openaiService.generateMessage(content, contactData, tenantId);

          if (!openaiResult.success) {
            throw new Error(`OpenAI error: ${openaiResult.error}`);
          }

          console.log('✅ Mensagem gerada pela OpenAI (Quepasa):', openaiResult.message);

          // Enviar a mensagem gerada como texto
          result = await sendMessageViaQuepasa(sessionName, phone, { text: openaiResult.message }, sessionToken);
          break;

        case 'groq':
          // Gerar mensagem usando Groq
          console.log('⚡ Gerando mensagem com Groq (Quepasa)...', content);

          const groqResult = await groqService.generateMessage(content, contactData, tenantId);

          if (!groqResult.success) {
            throw new Error(`Groq error: ${groqResult.error}`);
          }

          console.log('✅ Mensagem gerada pela Groq (Quepasa):', groqResult.message);

          // Enviar a mensagem gerada como texto
          result = await sendMessageViaQuepasa(sessionName, phone, { text: groqResult.message }, sessionToken);
          break;

        case 'openrouter': {
          const orResult = await openrouterService.generateMessage(content, contactData, tenantId);
          if (!orResult.success) throw new Error(`OpenRouter error: ${orResult.error}`);
          result = await sendMessageViaQuepasa(sessionName, phone, { text: orResult.message }, sessionToken);
          break;
        }

        case 'omnirouter': {
          const omniResult = await omnirouterService.generateMessage(content, contactData, tenantId);
          if (!omniResult.success) throw new Error(`OmniRouter error: ${omniResult.error}`);
          result = await sendMessageViaQuepasa(sessionName, phone, { text: omniResult.message }, sessionToken);
          break;
        }

        case 'sequence':
          // Para sequência, enviar todos os itens com delay entre eles
          if (!content.sequence || content.sequence.length === 0) {
            throw new Error('Sequence is empty');
          }

          let lastResult;
          for (let i = 0; i < content.sequence.length; i++) {
            const item = content.sequence[i];

            // Tratar tipo 'wait' como delay personalizado
            if (item.type === 'wait') {
              const waitTime = item.content?.waitTime || 30; // Default 30 segundos se não especificado
              console.log(`⏰ Aplicando espera personalizada de ${waitTime} segundos (Quepasa)...`);
              await new Promise(resolve => setTimeout(resolve, waitTime * 1000));

              // Para o wait, consideramos como "sucesso" para continuar a sequência
              lastResult = { success: true, messageId: 'wait-delay' };
              console.log(`✅ Espera de ${waitTime} segundos concluída (Quepasa)`);
              continue; // Pular para próximo item da sequência
            }

            lastResult = await this.sendMessageViaQuepasa(sessionName, phone, item.type, item.content, contactData, tenantId, sessionToken);

            if (!lastResult.success) {
              throw new Error(`Failed to send sequence item ${i + 1}: ${lastResult.error}`);
            }

            // Adicionar delay de 2-5 segundos entre mensagens da sequência para evitar spam (apenas entre mensagens reais)
            if (i < content.sequence.length - 1 && content.sequence[i + 1].type !== 'wait') {
              const sequenceDelay = Math.floor(Math.random() * 3000) + 2000; // 2-5 segundos
              await new Promise(resolve => setTimeout(resolve, sequenceDelay));
            }
          }
          result = lastResult;
          break;

        default:
          throw new Error(`Unsupported message type for Quepasa: ${messageType}`);
      }

      return {
        success: true,
        messageId: (result as any)?.id || null
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  private async sendMessageViaWaha(sessionName: string, phone: string, messageType: string, content: any, validatedChatId?: string, contactData?: any, tenantId?: string): Promise<{ success: boolean; messageId?: string; error?: string }> {
    try {
      let result;

      switch (messageType) {
        case 'text':
          result = await sendMessage(sessionName, phone, { text: this.formatWithHeader(content.text, content.headerText) }, validatedChatId);
          break;

        case 'image':
          result = await sendMessage(sessionName, phone, {
            image: { url: content.url },
            caption: this.formatWithHeader(content.caption || '', content.headerText)
          }, validatedChatId);
          break;

        case 'video':
          result = await sendMessage(sessionName, phone, {
            video: { url: content.url },
            caption: this.formatWithHeader(content.caption || '', content.headerText)
          }, validatedChatId);
          break;

        case 'audio':
          result = await sendMessage(sessionName, phone, {
            audio: { url: content.url }
          }, validatedChatId);
          break;

        case 'document':
          result = await sendMessage(sessionName, phone, {
            document: { url: content.url },
            fileName: content.fileName || 'document'
          }, validatedChatId);
          break;

        case 'openai':
          // Gerar mensagem usando OpenAI
          console.log('🤖 Gerando mensagem com OpenAI...', content);

          const openaiResult = await openaiService.generateMessage(content, contactData, tenantId);

          if (!openaiResult.success) {
            throw new Error(`OpenAI error: ${openaiResult.error}`);
          }

          console.log('✅ Mensagem gerada pela OpenAI:', openaiResult.message);

          // Enviar a mensagem gerada como texto
          result = await sendMessage(sessionName, phone, { text: openaiResult.message }, validatedChatId);
          break;

        case 'groq':
          // Gerar mensagem usando Groq
          console.log('⚡ Gerando mensagem com Groq...', content);

          const groqResult = await groqService.generateMessage(content, contactData, tenantId);

          if (!groqResult.success) {
            throw new Error(`Groq error: ${groqResult.error}`);
          }

          console.log('✅ Mensagem gerada pela Groq:', groqResult.message);

          // Enviar a mensagem gerada como texto
          result = await sendMessage(sessionName, phone, { text: groqResult.message }, validatedChatId);
          break;

        case 'openrouter': {
          const orResult = await openrouterService.generateMessage(content, contactData, tenantId);
          if (!orResult.success) throw new Error(`OpenRouter error: ${orResult.error}`);
          result = await sendMessage(sessionName, phone, { text: orResult.message }, validatedChatId);
          break;
        }

        case 'omnirouter': {
          const omniResult = await omnirouterService.generateMessage(content, contactData, tenantId);
          if (!omniResult.success) throw new Error(`OmniRouter error: ${omniResult.error}`);
          result = await sendMessage(sessionName, phone, { text: omniResult.message }, validatedChatId);
          break;
        }

        case 'sequence':
          // Para sequência, enviar todos os itens com delay entre eles
          if (!content.sequence || content.sequence.length === 0) {
            throw new Error('Sequence is empty');
          }

          let lastResult;
          for (let i = 0; i < content.sequence.length; i++) {
            const item = content.sequence[i];

            // Tratar tipo 'wait' como delay personalizado
            if (item.type === 'wait') {
              const waitTime = item.content?.waitTime || 30; // Default 30 segundos se não especificado
              console.log(`⏰ Aplicando espera personalizada de ${waitTime} segundos (WAHA)...`);
              await new Promise(resolve => setTimeout(resolve, waitTime * 1000));

              // Para o wait, consideramos como "sucesso" para continuar a sequência
              lastResult = { success: true, messageId: 'wait-delay' };
              console.log(`✅ Espera de ${waitTime} segundos concluída (WAHA)`);
              continue; // Pular para próximo item da sequência
            }

            lastResult = await this.sendMessageViaWaha(sessionName, phone, item.type, item.content, validatedChatId, contactData, tenantId);

            if (!lastResult.success) {
              throw new Error(`Failed to send sequence item ${i + 1}: ${lastResult.error}`);
            }

            // Adicionar delay de 2-5 segundos entre mensagens da sequência para evitar spam (apenas entre mensagens reais)
            if (i < content.sequence.length - 1 && content.sequence[i + 1].type !== 'wait') {
              const sequenceDelay = Math.floor(Math.random() * 3000) + 2000; // 2-5 segundos
              await new Promise(resolve => setTimeout(resolve, sequenceDelay));
            }
          }
          result = lastResult;
          break;

        default:
          throw new Error(`Unsupported message type: ${messageType}`);
      }

      return {
        success: true,
        messageId: (result as any)?.id || null
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  private async completeCampaign(campaignId: string) {
    try {
      const campaign = await prisma.campaign.findUnique({
        where: { id: campaignId },
        select: { nome: true, tenantId: true, totalContacts: true, sentCount: true, failedCount: true }
      });

      await prisma.campaign.update({
        where: { id: campaignId },
        data: {
          status: 'COMPLETED',
          completedAt: new Date()
        }
      });

      try {
        const fullCampaign = await prisma.campaign.findUnique({
          where: { id: campaignId },
          select: { sessionName: true, sessionNames: true, tenantId: true }
        });
        const sessionNames = fullCampaign?.sessionNames ? JSON.parse(fullCampaign.sessionNames) : [fullCampaign?.sessionName].filter(Boolean);
        await fleetIntegrationService.notifyCampaignLock('finish', campaignId, sessionNames, [], fullCampaign?.tenantId || 'default');
      } catch (e) {
        console.warn('Erro ao notificar conclusão no aquecedor:', e);
      }

      // Limpar índice da campanha do cache
      this.campaignSessionIndexes.delete(campaignId);

      console.log(`Campaign ${campaignId} completed`);

      // Notificar via WebSocket a conclusão da campanha
      if (campaign && campaign.tenantId && websocketService.isInitialized) {
        const successRate = campaign.totalContacts > 0
          ? Math.round(((campaign.sentCount || 0) / campaign.totalContacts) * 100)
          : 0;

        await websocketService.notifyTenant(campaign.tenantId, {
          title: 'Campanha Concluída',
          message: `A campanha "${campaign.nome}" foi concluída. Taxa de sucesso: ${successRate}%`,
          type: 'SUCCESS',
          data: {
            campaignId,
            campaignName: campaign.nome,
            status: 'COMPLETED',
            totalContacts: campaign.totalContacts,
            sentCount: campaign.sentCount || 0,
            failedCount: campaign.failedCount || 0,
            successRate
          }
        });

        // Disparar trigger de automação para campanha concluída
        await automationService.executeTrigger(TriggerType.CAMPAIGN_COMPLETED, {
          campaignId,
          campaignName: campaign.nome,
          tenantId: campaign.tenantId,
          totalContacts: campaign.totalContacts,
          sentCount: campaign.sentCount || 0,
          failedCount: campaign.failedCount || 0,
          successRate,
          completedAt: new Date()
        });
      }
    } catch (error) {
      console.error(`Error completing campaign ${campaignId}:`, error);
    }
  }

  /**
   * Dispara campanha interativa agendada
   */
  private async dispatchInteractiveCampaign(campaign: any) {
    try {
      console.log(`📅 Dispatching scheduled interactive campaign: ${campaign.name} (${campaign.id})`);

      const { interactiveCampaignDispatchService } = await import('./interactiveCampaignDispatchService');

      const result = await interactiveCampaignDispatchService.dispatchCampaign(campaign.id);

      // Atualizar status para STARTED e limpar scheduledDate
      await prisma.interactiveCampaign.update({
        where: { id: campaign.id },
        data: {
          status: 'STARTED',
          scheduledDate: null
        }
      });

      console.log(`✅ Interactive campaign ${campaign.id} dispatched successfully:`, result);

      // Notificar via WebSocket
      if (result && campaign.tenantId && websocketService.isInitialized) {
        await websocketService.notifyTenant(campaign.tenantId, {
          title: 'Campanha Interativa Disparada',
          message: `A campanha "${campaign.name}" foi disparada com sucesso. ${result.successCount} mensagens enviadas.`,
          type: 'SUCCESS',
          data: {
            campaignId: campaign.id,
            campaignName: campaign.name,
            totalContacts: result.totalContacts,
            successCount: result.successCount,
            errorCount: result.errorCount
          }
        });
      }
    } catch (error) {
      console.error(`Error dispatching interactive campaign ${campaign.id}:`, error);

      // Notificar falha via WebSocket
      if (campaign.tenantId && websocketService.isInitialized) {
        await websocketService.notifyTenant(campaign.tenantId, {
          title: 'Erro ao Disparar Campanha',
          message: `Erro ao disparar a campanha "${campaign.name}".`,
          type: 'ERROR',
          data: {
            campaignId: campaign.id,
            campaignName: campaign.name,
            error: error instanceof Error ? error.message : 'Unknown error'
          }
        });
      }
    }
  }
}

// Criar instância singleton
const campaignScheduler = new CampaignSchedulerService();

// Iniciar automaticamente quando o módulo for carregado
campaignScheduler.start();

export default campaignScheduler;
