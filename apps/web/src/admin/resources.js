// The admin console's tabs that are react-admin resources, one file per tab
// under ./tabs/. APPEND ONLY (docs/design/ADMIN-BUILD.md merge rules): each
// slice adds its own line and never reorders the others.
import AuditLog from './tabs/AuditLog';
import Credits from './tabs/Credits';
import ErrorsApi from './tabs/ErrorsApi';
import AskMcp from './tabs/AskMcp';
import Email from './tabs/Email';
import Ingestion from './tabs/Ingestion';
import People from './tabs/People';
import Revenue from './tabs/Revenue';
import { WorkspaceList, WorkspaceShow } from './tabs/Workspaces';
import PromoCodes from './tabs/PromoCodes';
import Alerts from './tabs/Alerts';
import Controls from './tabs/Controls';
import Jobs from './tabs/Jobs';
import Metering from './tabs/Metering';
import CostOfActions from './tabs/CostOfActions';
import Pricing from './tabs/Pricing';
import Health from './tabs/Health';
import Judgements from './tabs/Judgements';
import Calibration from './tabs/Calibration';
import Trials from './tabs/Trials';

export const RESOURCES = [
  { name: 'audit', list: AuditLog, options: { label: 'Audit log' } }, // tab 13 (A1)
  { name: 'credits', list: Credits, options: { label: 'Usage & credits' } }, // tab 4 (A2)
  { name: 'errors', list: ErrorsApi, options: { label: 'Errors & API' } }, // tab 7 (A6b)
  { name: 'ask', list: AskMcp, options: { label: 'Ask & MCP' } }, // tab 9 (A6b)
  { name: 'email', list: Email, options: { label: 'Email' } }, // tab 14 (A6b)
  { name: 'workspaces', list: WorkspaceList, show: WorkspaceShow, options: { label: 'Workspaces' } }, // tab 2 (A5)
  { name: 'people', list: People, options: { label: 'Users' } }, // tab 3 (A5)
  { name: 'revenue', list: Revenue, options: { label: 'Revenue & costs' } }, // tab 5 (A5)
  { name: 'ingestion', list: Ingestion, options: { label: 'Ingestion health' } }, // tab 6 (A5)
  { name: 'promos', list: PromoCodes, options: { label: 'Promo codes' } }, // tab 10 (A3)
  { name: 'alerts', list: Alerts, options: { label: 'Alerts' } }, // tab 12 (A8)
  { name: 'controls', list: Controls, options: { label: 'Account controls' } }, // tab 2 actions (A7)
  { name: 'jobs', list: Jobs, options: { label: 'Jobs & crawls' } }, // tab 8 (A7)
  { name: 'metering', list: Metering, options: { label: 'Metering health' } }, // A11
  { name: 'cost-of-actions', list: CostOfActions, options: { label: 'Cost of actions' } }, // SEO S2c
  { name: 'pricing', list: Pricing, options: { label: 'Pricing' } }, // tab 11 (A4)
  { name: 'health', list: Health, options: { label: 'Health' } }, // CVL-372 ops health
  { name: 'judgements', list: Judgements, options: { label: 'Judgements' } }, // bug-hardening R5
  { name: 'calibration', list: Calibration, options: { label: 'Calibration' } }, // CVL-388 S12b (the Do-line check's review)
  { name: 'trials', list: Trials, options: { label: 'Trials & limits' } }, // CVL-388 S40
];
