/** Server-side boundary for the official Meta WhatsApp Cloud API. */
export type WhatsAppConsentState = "unknown" | "opted-in" | "opted-out";
export type TemplateCategory = "utility" | "marketing" | "authentication";
export type WhatsAppConfig = { graphApiVersion:string; phoneNumberId:string; businessAccountId:string; accessToken:string; demoMode:boolean };
export const metaWhatsAppConfig:WhatsAppConfig={graphApiVersion:process.env.META_GRAPH_API_VERSION??"v23.0",phoneNumberId:process.env.META_WHATSAPP_PHONE_NUMBER_ID??"",businessAccountId:process.env.META_WHATSAPP_BUSINESS_ACCOUNT_ID??"",accessToken:"",demoMode:true};
export function canSendTemplate(consent:WhatsAppConsentState, category:TemplateCategory){return consent==="opted-in"&&(category==="utility"||category==="marketing"||category==="authentication");}
export function templateGuard(consent:WhatsAppConsentState, templateName:string){if(consent!=="opted-in")throw new Error(`Template ${templateName} blocked: customer consent is required.`);if(metaWhatsAppConfig.demoMode)throw new Error("Meta WhatsApp Cloud API is not enabled; demo mode is active.");return true;}
