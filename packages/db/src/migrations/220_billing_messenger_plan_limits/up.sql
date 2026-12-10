-- 220_billing_messenger_plan_limits
-- Lift the free plan's limits on workspaces that already exist (up-messenger UP-6).
-- Bounded context: billing
-- Idempotent: every statement only raises a value that is still below its target.
--
-- Up has no paid plan. The free plan now allows 100 members in a workspace
-- (the group cap in the design) and 5 workspaces per account, where the
-- baseline allowed 5 and 1 (apps/billing-worker/src/plan-catalog.ts). A plan's
-- entitlements are COPIED into billing_entitlements when the plan is assigned,
-- so changing the catalog reaches new workspaces only. These statements bring
-- the rows of workspaces created before the change up to the same values.
--
-- Scope, on purpose narrow:
--   - only rows a plan wrote (source = 'plan'), never a manual override
--   - only workspaces whose subscription is on the free plan
--   - only upwards: a row already at or above the new value is left alone
--
-- Reversing it is another migration that lowers the same rows, together with
-- the catalog.

UPDATE billing_entitlements
   SET limit_value = 100,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE entitlement_key = 'limit.members'
   AND source = 'plan'
   AND limit_value IS NOT NULL
   AND limit_value < 100
   AND subscription_id IN (
     SELECT s.id FROM billing_subscriptions s
     INNER JOIN billing_plans p ON p.id = s.plan_id
     WHERE p.code = 'free'
   );

UPDATE billing_entitlements
   SET limit_value = 5,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE entitlement_key = 'limit.organizations'
   AND source = 'plan'
   AND limit_value IS NOT NULL
   AND limit_value < 5
   AND subscription_id IN (
     SELECT s.id FROM billing_subscriptions s
     INNER JOIN billing_plans p ON p.id = s.plan_id
     WHERE p.code = 'free'
   );

UPDATE billing_entitlements
   SET enabled = 1,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE entitlement_key = 'feature.multi_org'
   AND source = 'plan'
   AND enabled = 0
   AND subscription_id IN (
     SELECT s.id FROM billing_subscriptions s
     INNER JOIN billing_plans p ON p.id = s.plan_id
     WHERE p.code = 'free'
   );
