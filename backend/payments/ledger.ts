// The only two ways gems move because of real money: credit once, and take back once.

export async function creditOnce(models: any, p: {
  purchaseId: string; userId: string; pack: any; price: number; method: string; providerRef?: string;
}): Promise<{ credited: boolean; user: any }> {
  const { User, Purchase } = models;
  const user = await User.findOne({ id: p.userId });
  if (!user) throw new Error('User not found');
  let purchase: any;
  try {
    // The unique id is the idempotency lock: a webhook and a return-page check can race safely.
    purchase = await Purchase.create({
      id: p.purchaseId, userId: user.id, username: user.username || 'Unknown', packId: p.pack.id,
      packName: p.pack.name || 'Diamond Pack', price: p.price, gems: p.pack.gems,
      providerRef: p.providerRef, paymentMethod: p.method, status: 'completed',
    });
  } catch (e: any) {
    if (e.code === 11000) return { credited: false, user };
    throw e;
  }
  try {
    const updated = await User.findOneAndUpdate({ id: user.id }, { $inc: { gems: p.pack.gems } }, { new: true });
    if (!updated) throw new Error('User not found while crediting');
    return { credited: true, user: updated };
  } catch (e) {
    await Purchase.deleteOne({ _id: purchase._id });   // let a retry credit instead of losing the payment
    throw e;
  }
}

/** Refund or chargeback. Removes the gems once; a balance never goes below zero. */
export async function revokePurchase(models: any, providerRef: string, status: 'refunded' | 'disputed') {
  const { User, Purchase } = models;
  const p = await Purchase.findOneAndUpdate({ providerRef, status: 'completed' }, { $set: { status } });
  if (!p || !p.gems) return false;
  await User.updateOne(
    { id: p.userId },
    [{ $set: { gems: { $max: [0, { $subtract: [{ $ifNull: ['$gems', 0] }, p.gems] }] } } }],
    { updatePipeline: true },
  );
  console.warn(`[payments] ${status}: removed ${p.gems} gems from ${p.userId} (${p.id})`);
  return true;
}
