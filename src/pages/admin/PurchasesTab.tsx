import React from 'react';
import toast from 'react-hot-toast';
import { apiFetch } from '../../lib/auth';
import { Users as UsersIcon, Video, Shield, DollarSign, Settings as SettingsIcon, LogOut, Lock, Search, Plus, Ban, CheckCircle, XCircle, AlertTriangle, Save, RefreshCw, Key, Database, Globe, Smartphone, Mail, Zap, ShieldCheck, Gift as GiftIcon, ShoppingBag, Trash2, ChevronDown, Server } from 'lucide-react';
import { FreeFireDiamond } from '../../components/FreeFireDiamond';
import { COUNTRIES } from '../../lib/countries';

export const PurchasesTab = (props: any) => {
  const { serverHealth, usersList, demoUsersList, purchasesList, searchUserQuery, setSearchUserQuery, handleBanUser, setSelectedUserGemsModal, selectedEditUserModal, setSelectedEditUserModal, userToDelete, setUserToDelete, handleDeleteUser, editUserData, setEditUserData, isCountryDropdownOpen, setIsCountryDropdownOpen, countryDropdownRef, handleSaveUserEdit, reportsList, mailboxList, isGiftModalOpen, setIsGiftModalOpen, editGiftData, setEditGiftData, handleSaveGift, handleDeleteGift, giftsList, monetizationTab, setMonetizationTab, packsList, isPackModalOpen, setIsPackModalOpen, editPackData, setEditPackData, handleSavePack, handleDeletePack, vipPlansList, isVipPlanModalOpen, setIsVipPlanModalOpen, editVipPlanData, setEditVipPlanData, handleSaveVipPlan, handleDeleteVipPlan, settingsSubTab, settings, setSettings, handleSaveSettings, handleFileUpload, isUploadingFile, testEmail, setTestEmail, testEmailStatus, handleSendTestEmail, testingStorage, handleTestStorage, navigate, setUsersList, setReportsList, setDemoUsersList, setGiftsList, setPacksList, setVipPlansList, setPurchasesList, setMailboxList, handleReportAction, deleteMailboxMessage, addAdminDemoUser, updateAdminDemoUser, deleteAdminDemoUser, handleEditUserAvatarUpload, handleOpenEditModal, handleAdminLogin, loadAdminData, checkHealthAndSettings, restoreSession } = props;

  
  const refund = async (p: any) => {
    if (!window.confirm(`Mark this purchase refunded and take back ${p.gems || 0} gems from ${p.username}? Return the money itself in the payment provider's dashboard.`)) return;
    try {
      await apiFetch(`/api/admin/purchases/${p.id}/refund`, { method: 'POST' });
      toast.success('Purchase refunded');
      setPurchasesList((list: any[]) => list.map(x => (x.id === p.id ? { ...x, status: 'refunded' } : x)));
    } catch (e: any) {
      toast.error(e.message || 'Failed to refund');
    }
  };
  
  return (
<div className="space-y-6">
            <h1 className="text-2xl font-black text-white">Gems Packs Purchase History</h1>
            <p className="text-xs text-gray-400 mt-1">Recent transactions and pack purchases by users.</p>
            
            <div className="bg-[#181a20] border border-gray-800 rounded-3xl overflow-hidden shadow-lg">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#1f232b] text-gray-400 font-bold uppercase tracking-wider">
                  <tr>
                    <th className="p-4">Transaction ID</th>
                    <th className="p-4">User</th>
                    <th className="p-4">Pack Name</th>
                    <th className="p-4">Price</th>
                    <th className="p-4">Payment Method</th>
                    <th className="p-4">Date</th>
                    <th className="p-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-800 text-gray-300">
                  {purchasesList.length === 0 ? (
                    <tr><td colSpan={7} className="p-4 text-center">No purchases found.</td></tr>
                  ) : purchasesList.map(p => (
                    <tr key={p.id} className="hover:bg-gray-800/40">
                      <td className="p-4 font-mono text-gray-500">{p.id.substring(0, 15)}</td>
                      <td className="p-4">{p.username}</td>
                      <td className="p-4 text-amber-400 font-bold">{p.packName}</td>
                      <td className="p-4 font-mono">${(p.price || 0).toFixed(2)}</td>
                      <td className="p-4 uppercase text-[10px] bg-gray-800 px-2 py-1 rounded inline-block mt-2 font-bold tracking-wider">{p.paymentMethod}</td>
                      <td className="p-4">{new Date(p.createdAt).toLocaleString()}</td>
                      <td className="p-4 text-right">
                        {(p as any).status && (p as any).status !== 'completed' ? (
                          <span className="uppercase text-[10px] font-bold text-red-300">{(p as any).status}</span>
                        ) : (
                          <button
                            onClick={() => refund(p)}
                            className="px-3 py-1.5 bg-red-500/10 hover:bg-red-500/20 text-red-300 rounded-lg font-bold transition-colors"
                          >
                            Refund
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
  );
};
