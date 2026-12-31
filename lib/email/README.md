# Email

All mail goes through `sendEmail()` in `client.ts`. Templates and sending functions live in `templates.ts`; never import a provider SDK anywhere else.

The provider is chosen by `EMAIL_PROVIDER`, or worked out from the settings present: Amazon SES (recommended), Brevo, Mailchimp Transactional, or `log`, which prints emails in development. Setup is in [DEPLOYMENT.md](../../DEPLOYMENT.md#email-service-setup).
