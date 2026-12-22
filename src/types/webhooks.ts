export type WebsiteStatus = 'active' | 'inactive';

export type WebhookProcessingStatus =
  | 'pending'
  | 'processed'
  | 'duplicate'
  | 'failed';

export type WebhookRequestStatus =
  | 'success'
  | 'duplicate'
  | 'failed'
  | 'rejected'
  | 'retried';

export interface FieldMappingConfig {
  local_lead_id?: string;
  name?: string;
  phone?: string;
  email?: string;
  model?: string;
  location?: string;
  source?: string;
}

export interface StandardWebhookLeadData {
  local_lead_id: string | number;
  name: string;
  phone: string;
  email: string | null;
  model: string | null;
  location: string | null;
  source: string;
}

export interface StandardWebhookPayload {
  event_id: string;
  website_id: string;
  event: string;
  data: StandardWebhookLeadData;
  created_at: string;
}

export interface DentalClinicOption {
  id: number;
  dealerCode: string;
  dealerName: string;
  city: string | null;
  timezone: string;
}

export interface RegisteredWebsitePublic {
  id: number;
  dealerId: number | null;
  dealerName: string | null;
  websiteName: string;
  websiteId: string;
  websiteUrl: string;
  siteCategory: 'dental';
  framework: string;
  databaseType: string;
  apiKeyMasked: string;
  supportedEvents: string[];
  fieldMapping: FieldMappingConfig | null;
  status: WebsiteStatus;
  totalLeadsReceived: number;
  successfulWebhooks: number;
  failedWebhooks: number;
  pendingWebhooks: number;
  lastWebhookReceived: string | null;
  lastWebhookReceivedIst: string | null;
  createdAt: string;
  createdAtIst: string;
  updatedAt: string;
}

export interface WebhookDashboardStats {
  totalWebsites: number;
  activeWebsites: number;
  totalWebhooksReceived: number;
  successfulWebhooks: number;
  failedWebhooks: number;
  pendingWebhooks: number;
  totalLeadsReceived: number;
  lastReceivedEvent: {
    eventId: string;
    websiteId: string;
    websiteName: string | null;
    eventType: string;
    receivedAt: string;
    receivedAtIst: string;
  } | null;
}

export interface WebhookLogItem {
  id: number;
  eventRowId: number | null;
  websiteId: string;
  websiteName: string | null;
  eventId: string | null;
  eventType: string | null;
  requestStatus: WebhookRequestStatus;
  processingStatus: WebhookProcessingStatus | null;
  responseCode: number;
  processingTimeMs: number | null;
  ipAddress: string | null;
  payload: Record<string, unknown> | null;
  errorMessage: string | null;
  retryCount: number;
  canRetry: boolean;
  createdAt: string;
  createdAtIst: string;
}

export interface CentralWebhookLeadItem {
  id: number;
  websiteId: string;
  websiteName: string | null;
  dealerId: number | null;
  dealerName: string | null;
  eventId: string | null;
  localLeadId: string;
  customerName: string;
  phone: string;
  email: string | null;
  model: string | null;
  location: string | null;
  source: string;
  rawData: Record<string, unknown> | null;
  eventCreatedAt: string | null;
  eventCreatedAtIst: string | null;
  receivedAt: string;
  receivedAtIst: string;
}
