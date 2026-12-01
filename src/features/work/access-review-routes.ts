import type { Hono } from 'hono';
import type { AppEnv } from '../../platform/types';
import { ApiError, id, jsonBody, now } from '../../platform/http';
import { verifyOutcome } from '../execution/verification';
import { accessReviewSchedules, processDueAccessReviews, scheduleAccessReview } from './access-review-schedule';
import { accessReview, accessReviews, decideAccessReview } from './access-reviews';
import { queueReviewRemoval, removalGrants } from './access-review-execution';
import { permit, type WorkContext } from './core';

async function auditReviewRead(ctx: WorkContext, target: string, action = 'work.access_review_read') {
  await ctx.env.DB.prepare('INSERT INTO audit_events VALUES(?,?,?,?,?,?,?)')
    .bind(id(),ctx.principal.workspaceId,ctx.principal.userId,action,target,'{}',now()).run();
}

export function registerAccessReviewRoutes(app: Hono<AppEnv>) {
  app.get('/access-review-schedules',async c=>c.json({items:await accessReviewSchedules({env:c.env,principal:c.get('principal')})}));
  app.post('/access-review-schedules',async c=>c.json(await scheduleAccessReview({env:c.env,principal:c.get('principal')},await jsonBody(c)),201));
  app.post('/access-review-schedules/process',async c=>c.json(await processDueAccessReviews({env:c.env,principal:c.get('principal')})));
  app.get('/access-reviews',async c=>{
    const ctx={env:c.env,principal:c.get('principal')};
    const items=await accessReviews(ctx);
    if (items.some(item=>!item.assignedToYou)) await auditReviewRead(ctx,'registry');
    return c.json({items});
  });
  app.get('/access-reviews/:id',async c=>{
    const ctx={env:c.env,principal:c.get('principal')};
    const review=await accessReview(ctx,c.req.param('id'));
    if (!review.assignedToYou) await auditReviewRead(ctx,review.id);
    return c.json(review);
  });
  app.post('/access-reviews/:id/items/:item/decision',async c=>c.json(await decideAccessReview(
    {env:c.env,principal:c.get('principal')},c.req.param('id'),c.req.param('item'),(await jsonBody(c)).decision)));
  app.get('/access-reviews/:id/items/:item/grants',async c=>c.json({items:await removalGrants(
    {env:c.env,principal:c.get('principal')},c.req.param('id'),c.req.param('item'))}));
  app.post('/access-reviews/:id/items/:item/removal',async c=>c.json(await queueReviewRemoval(
    {env:c.env,principal:c.get('principal')},c.req.param('id'),c.req.param('item'),await jsonBody(c))));
  app.post('/access-reviews/:id/items/:item/verify',async c=>{
    const ctx={env:c.env,principal:c.get('principal')};
    const review=await accessReview(ctx,c.req.param('id'));
    permit(ctx,['owner']);
    if (review.historical)
      throw new ApiError(409,'access_review_historical','Restored reviews are read-only');
    const item=review.items.find(item=>item.id===c.req.param('item'));
    if (!item?.execution || item.execution.state!=='effect_verified')
      throw new ApiError(409,'access_review_readback_pending','Wait for execution to record the provider result');
    await verifyOutcome(ctx,{operationId:item.execution.operationId,verifierVersion:1});
    return c.json(await accessReview(ctx,review.id));
  });
  app.get('/access-reviews/:id/export',async c=>{
    const ctx={env:c.env,principal:c.get('principal')};
    const {assignedToYou:_assignedToYou,...review}=await accessReview(ctx,c.req.param('id'));
    await auditReviewRead(ctx,review.id,'work.access_review_exported');
    c.header('Cache-Control','no-store');
    c.header('Content-Disposition',`attachment; filename="linen-access-review-${review.id}.json"`);
    return c.json({schemaVersion:1,exportedAt:now(),...review});
  });
}
