import React, { Suspense, useRef, useState, useMemo, useEffect } from 'react';
import {
  UploadCloud,
  WifiOff,
  RefreshCw,
  XCircle,
  CheckCircle2,
  Trash2,
  Eye,
  EyeOff,
  Play,
  Loader2,
  Layout,
  Grid,
  ChevronLeft,
  ChevronRight,
  Globe,
  Lock,
  FolderPlus,
  FolderOpen,
  ArrowRight,
  Pencil,
} from 'lucide-react';
import { FrostedFolderCard } from '../../../page/assignments/components/common/FrostedFolderCard';
import '../../../styles/AssignmentsManagementPage.css';
import { useStudent } from '../../../context';
import { useVideoUploadMachine } from '../../../modules/finalReviewVideos/application/useVideoUploadMachine';
import { useFinalReviewVideos } from '../../../modules/finalReviewVideos/application/useFinalReviewVideos';
import {
  FINAL_REVIEW_ACCEPTED_VIDEO_EXTENSIONS,
  FINAL_REVIEW_SERVICE_ID,
} from '../../../modules/finalReviewVideos/domain/constants';
import { defaultFinalReviewVideosRepository } from '../../../modules/finalReviewVideos/infrastructure/finalReviewVideosRepository';
import { defaultGoogleDriveVideoStorage } from '../../../modules/finalReviewVideos/infrastructure/googleDriveVideosStorage';
import type { FinalReviewVideoCatalogItem } from '../../../modules/finalReviewVideos/domain/types';
import '../../../styles/FinalReviewVideos.css';
import { withoutLimitWords } from '../../../utils/limitWords';

const ProtectedVideoPlayer = React.lazy(() => import('../../videos/ProtectedVideoPlayer'));

interface FinalReviewVideosTabProps {
  showAlert: (
    title: string,
    message: string,
    type?: 'success' | 'error' | 'info' | 'warning'
  ) => void;
}

type MultiviewMode = 'list' | 'split' | 'grid';

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
}

function formatSpeed(bytesPerSecond: number): string {
  if (!bytesPerSecond) return '—';
  const mbps = bytesPerSecond / (1024 * 1024);
  if (mbps >= 1) return `${mbps.toFixed(1)} MB/s`;
  const kbps = bytesPerSecond / 1024;
  return `${kbps.toFixed(0)} KB/s`;
}

function formatETA(bytesRemaining: number, bytesPerSecond: number): string {
  if (!bytesPerSecond || bytesRemaining <= 0) return '—';
  const seconds = Math.ceil(bytesRemaining / bytesPerSecond);
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.ceil(seconds / 60)}m`;
  return `${Math.ceil(seconds / 3600)}h`;
}

function publishLabel({ preparing, isPublished }: FinalReviewVideoCatalogItem): string {
  if (preparing === 'failed') return 'الملف ده فيه مشكلة، امسحه وارفعه تاني';
  if (!isPublished) return 'مخفي';
  return preparing ? 'بيتجهز، هيظهر للطلاب بعد دقايق' : 'منشور للطلاب';
}

const STATUS_LABELS: Record<string, string> = {
  idle: 'جاهز للرفع',
  checking_folder: 'جاري تجهيز الرفع...',
  uploading: 'جاري رفع الفيديو... سيب الصفحة مفتوحة لحد ما يخلص',
  saving_db: 'جاري حفظ بيانات الفيديو في قاعدة البيانات...',
  paused_offline: 'متوقف مؤقتاً — لا يوجد اتصال بالإنترنت',
  error: 'تعذر إكمال الرفع',
  success: 'تم رفع الفيديو وحفظه بنجاح!',
};

const FinalReviewVideosTab: React.FC<FinalReviewVideosTabProps> = ({ showAlert }) => {
  const { student } = useStudent();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [previewVideoId, setPreviewVideoId] = useState<string | null>(null);
  const [busyVideoId, setBusyVideoId] = useState<string | null>(null);
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [newFolderName, setNewFolderName] = useState('');
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [draggedVideoId, setDraggedVideoId] = useState<string | null>(null);
  const [dragOverFolder, setDragOverFolder] = useState<string | null>(null);
  const [multiviewMode, setMultiviewMode] = useState<MultiviewMode>('list');
  const [uploadStartTime, setUploadStartTime] = useState<number | null>(null);
  const [lastProgressTime, setLastProgressTime] = useState<number>(0);
  const [smoothedProgress, setSmoothedProgress] = useState(0);
  const [uploadSpeed, setUploadSpeed] = useState(0);

  const {
    state,
    networkHealth,
    updateDraft,
    startUpload,
    retryUpload,
    cancelUpload,
    resetUpload,
  } = useVideoUploadMachine({
    adminEmail: student?.email || 'admin',
  });

  const { videos, folders, isLoading, loadError } = useFinalReviewVideos({
    serviceId: FINAL_REVIEW_SERVICE_ID,
    includeUnpublished: true,
  });

  const visibleVideos = useMemo(() => {
    if (selectedFolder) {
      return videos.filter((v) => v.groupFolder === selectedFolder);
    }
    return folders.length > 0 ? videos.filter((v) => !v.groupFolder) : videos;
  }, [videos, selectedFolder, folders.length]);

  const isBusy =
    state.status === 'checking_folder' ||
    state.status === 'uploading' ||
    state.status === 'saving_db';

  // Smooth progress interpolation
  useEffect(() => {
    if (state.status === 'uploading' && state.totalBytes > 0) {
      const now = Date.now();
      if (lastProgressTime > 0) {
        const deltaTime = (now - lastProgressTime) / 1000;
        const deltaBytes = state.bytesUploaded - (state.totalBytes * smoothedProgress / 100);
        if (deltaTime > 0) {
          setUploadSpeed(deltaBytes / deltaTime);
        }
      }
      setLastProgressTime(now);
      setSmoothedProgress(prev => {
        const target = state.progress;
        const diff = target - prev;
        return prev + diff * 0.15;
      });
    } else if (state.status === 'idle' || state.status === 'error' || state.status === 'success') {
      setSmoothedProgress(state.progress);
      setUploadSpeed(0);
      setLastProgressTime(0);
    }
  }, [state.status, state.progress, state.bytesUploaded, state.totalBytes, smoothedProgress, lastProgressTime]);

  useEffect(() => {
    if (state.status === 'uploading' && !uploadStartTime) {
      setUploadStartTime(Date.now());
    } else if (state.status !== 'uploading') {
      setUploadStartTime(null);
    }
  }, [state.status, uploadStartTime]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null;
    if (!file) return;
    const baseName = file.name.replace(/\.[^/.]+$/, '');
    updateDraft({
      file,
      title: state.draft.title.trim() ? state.draft.title : baseName,
    });
  };

  const handleTogglePublish = async (videoId: string, currentPublished: boolean) => {
    setBusyVideoId(videoId);
    try {
      await defaultFinalReviewVideosRepository.updateVideoCatalogItem(videoId, {
        isPublished: !currentPublished,
      });
      showAlert(
        'تم التحديث',
        !currentPublished ? 'تم نشر الفيديو للمشتركين.' : 'تم إخفاء الفيديو عن الطلاب.',
        'success'
      );
    } catch (err: any) {
      showAlert('خطأ', err?.message || 'تعذر تحديث حالة النشر.', 'error');
    } finally {
      setBusyVideoId(null);
    }
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newFolderName.trim();
    if (!clean) return;
    setIsCreatingFolder(true);
    try {
      await defaultFinalReviewVideosRepository.createFolder(clean);
      setNewFolderName('');
      setSelectedFolder(clean);
      updateDraft({ groupFolder: clean });
      showAlert('تم الإنشاء', `تم إنشاء مجلد «${clean}» بنجاح.`, 'success');
    } catch (err: any) {
      showAlert('خطأ', err?.message || 'تعذر إنشاء المجلد.', 'error');
    } finally {
      setIsCreatingFolder(false);
    }
  };

  const handleDeleteFolder = async (folderName: string) => {
    if (!window.confirm(`هل أنت متأكد من حذف مجلد «${folderName}»؟ (سيتم نقل فيديوهاته للعام بدون حذفها)`)) return;
    setBusyVideoId(`folder:${folderName}`);
    try {
      await defaultFinalReviewVideosRepository.deleteFolder(folderName);
      if (selectedFolder === folderName) setSelectedFolder(null);
      if (state.draft.groupFolder === folderName) updateDraft({ groupFolder: '' });
      showAlert('تم الحذف', `تم حذف المجلد «${folderName}» ونقل فيديوهاته للعام.`, 'success');
    } catch (err: any) {
      showAlert('خطأ', err?.message || 'تعذر حذف المجلد.', 'error');
    } finally {
      setBusyVideoId(null);
    }
  };

  const handleRenameFolder = async (oldName: string) => {
    const nextName = window.prompt('أدخل الاسم الجديد للمجلد:', oldName)?.trim();
    if (!nextName || nextName === oldName) return;
    setBusyVideoId(`folder:${oldName}`);
    try {
      await defaultFinalReviewVideosRepository.renameFolder(oldName, nextName);
      if (selectedFolder === oldName) setSelectedFolder(nextName);
      if (state.draft.groupFolder === oldName) updateDraft({ groupFolder: nextName });
      showAlert('تمت التسمية', `تم تغيير اسم المجلد إلى «${nextName}».`, 'success');
    } catch (err: any) {
      showAlert('خطأ', err?.message || 'تعذر إعادة تسمية المجلد.', 'error');
    } finally {
      setBusyVideoId(null);
    }
  };

  const handleRenameVideo = async (videoId: string, currentTitle: string) => {
    const nextTitle = window.prompt('أدخل الاسم الجديد للفيديو:', currentTitle)?.trim();
    if (!nextTitle || nextTitle === currentTitle) return;
    setBusyVideoId(videoId);
    try {
      await defaultFinalReviewVideosRepository.updateVideoCatalogItem(videoId, { title: nextTitle });
      showAlert('تمت التسمية', `تم تغيير اسم الفيديو إلى «${nextTitle}».`, 'success');
    } catch (err: any) {
      showAlert('خطأ', err?.message || 'تعذر إعادة تسمية الفيديو.', 'error');
    } finally {
      setBusyVideoId(null);
    }
  };

  const handleMoveVideoToFolder = async (videoId: string, targetFolder: string) => {
    setBusyVideoId(videoId);
    try {
      await defaultFinalReviewVideosRepository.updateVideoCatalogItem(videoId, {
        groupFolder: targetFolder || undefined,
      });
      showAlert('تم النقل', targetFolder ? `تم نقل الفيديو إلى مجلد «${targetFolder}».` : 'تم نقل الفيديو خارج المجلدات.', 'success');
    } catch (err: any) {
      showAlert('خطأ', err?.message || 'تعذر نقل الفيديو.', 'error');
    } finally {
      setBusyVideoId(null);
    }
  };

  const handleDeleteVideo = async (videoId: string, title: string) => {
    if (!window.confirm(`هل أنت متأكد من حذف الفيديو "${title}" نهائياً؟`)) return;
    setBusyVideoId(videoId);
    try {
      const driveFileId = await defaultFinalReviewVideosRepository.deleteVideoRecord(videoId);
      if (driveFileId) {
        await defaultGoogleDriveVideoStorage.deleteVideo(driveFileId);
      }
      if (previewVideoId === videoId) setPreviewVideoId(null);
      showAlert('تم الحذف', 'تم حذف الفيديو نهائياً.', 'success');
    } catch (err: any) {
      showAlert('خطأ', err?.message || 'تعذر حذف الفيديو.', 'error');
    } finally {
      setBusyVideoId(null);
    }
  };

  const handleTogglePublic = async (videoId: string, currentPublic: boolean) => {
    setBusyVideoId(videoId);
    try {
      await defaultFinalReviewVideosRepository.updateVideoCatalogItem(videoId, {
        isPublic: !currentPublic,
      });
      showAlert(
        'تم التحديث',
        !currentPublic
          ? 'تم فتح الفيديو للجميع (مشتركين وغير مشتركين في المراجعة النهائية).'
          : 'تم قصر الفيديو على المشتركين الموافق عليهم فقط.',
        'success'
      );
    } catch (err: any) {
      showAlert('خطأ', err?.message || 'تعذر تحديث صلاحية الوصول للفيديو.', 'error');
    } finally {
      setBusyVideoId(null);
    }
  };

  const bytesRemaining = state.totalBytes > 0 ? state.totalBytes - state.bytesUploaded : 0;
  const eta = formatETA(bytesRemaining, uploadSpeed);

  return (
    <div className="admin-content frv-container">

      {!networkHealth.isOnline && (
        <div className="frv-network-banner frv-network-banner--offline" role="alert">
          <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <WifiOff size={18} />
            لا يوجد اتصال بالإنترنت حالياً. لن يتم فقدان بيانات الرفع ويمكنك إعادة المحاولة فور عودة الشبكة.
          </span>
        </div>
      )}

      <div className="frv-upload-card">
        <div className="frv-form-grid">
          <div className="frv-field">
            <label htmlFor="frv-title">عنوان الفيديو *</label>
            <input
              id="frv-title"
              type="text"
              className="frv-input"
              placeholder="مثال: المراجعة النهائية — المحاضرة الأولى"
              value={state.draft.title}
              disabled={isBusy}
              onChange={(e) => updateDraft({ title: e.target.value })}
            />
          </div>

          <div className="frv-field">
            <label htmlFor="frv-desc">وصف مختصر (اختياري)</label>
            <textarea
              id="frv-desc"
              rows={2}
              className="frv-textarea"
              placeholder="ملخص لمحتوى الفيديو..."
              value={state.draft.description}
              disabled={isBusy}
              onChange={(e) => updateDraft({ description: e.target.value })}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.85rem', alignItems: 'center' }}>
            <div className="frv-field">
              <label htmlFor="frv-folder-select">المجلد (اختياري)</label>
              <select
                id="frv-folder-select"
                className="frv-input"
                value={state.draft.groupFolder || ''}
                disabled={isBusy}
                onChange={(e) => updateDraft({ groupFolder: e.target.value })}
              >
                <option value="">بدون مجلد (فيديو عام)</option>
                {folders.map((folder) => (
                  <option key={folder} value={folder}>
                    {folder}
                  </option>
                ))}
              </select>
            </div>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.9rem', fontWeight: 600, color: '#0f172a', paddingTop: '1.25rem' }}>
              <input
                type="checkbox"
                checked={Boolean(state.draft.isPublic)}
                disabled={isBusy}
                onChange={(e) => updateDraft({ isPublic: e.target.checked })}
              />
              فيديو علني للكل (متاح للمشتركين وغير المشتركين)
            </label>
          </div>

          <div className="frv-field">
            <label>ملف الفيديو *</label>
            <input
              ref={fileInputRef}
              type="file"
              accept={`video/*,${FINAL_REVIEW_ACCEPTED_VIDEO_EXTENSIONS.join(',')}`}
              style={{ display: 'none' }}
              disabled={isBusy}
              onChange={handleFileChange}
            />
            <div
              className="frv-file-drop"
              onClick={() => !isBusy && fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && !isBusy) {
                  fileInputRef.current?.click();
                }
              }}
            >
              <UploadCloud size={28} color="#f97316" style={{ margin: '0 auto 6px' }} />
              {state.draft.file ? (
                <div>
                  <strong>{state.draft.file.name}</strong>
                  <div style={{ fontSize: '0.8rem', color: '#64748b', marginTop: '2px' }}>
                    {formatBytes(state.draft.file.size)}
                  </div>
                </div>
              ) : (
                <div style={{ color: '#475569', fontSize: '0.9rem' }}>
                  اضغط لاختيار ملف فيديو (MP4, WebM, MOV, MKV)
                </div>
              )}
            </div>
          </div>
        </div>

        {state.status !== 'idle' && (
          <div className="frv-progress-box">
            <div className="frv-progress-label">
              <span>{STATUS_LABELS[state.status] || state.status}</span>
              <span>{Math.round(smoothedProgress)}%</span>
            </div>
            <div className="frv-progress-track">
              <div
                className={`frv-progress-fill ${
                  state.status === 'success' ? 'frv-progress-fill--success' :
                  state.status === 'error' ? 'frv-progress-fill--error' :
                  state.status === 'paused_offline' ? 'frv-progress-fill--paused' : ''
                }`}
                style={{ width: `${Math.max(0, Math.min(100, smoothedProgress))}%` }}
              />
            </div>
            {state.status === 'uploading' && (
              <div className="frv-progress-detail">
                <span className="frv-progress-speed">
                  <span>⚡</span> {formatSpeed(uploadSpeed)}
                </span>
                <span className="frv-progress-eta">
                  <span>⏱</span> {eta}
                </span>
                <span>{formatBytes(state.bytesUploaded)} / {formatBytes(state.totalBytes)}</span>
              </div>
            )}
            {state.errorMessage && (
              <div style={{ color: '#b91c1c', fontSize: '0.85rem', marginTop: '4px' }}>
                {withoutLimitWords(state.errorMessage)}
              </div>
            )}
            {state.status === 'success' && (
              <div style={{ color: '#047857', fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <CheckCircle2 size={16} />
                تم رفع الفيديو. بيتجهز دلوقتي وهيظهر للطلاب لوحده بعد دقايق، وتقدر تقفل الصفحة.
              </div>
            )}
          </div>
        )}

        <div className="frv-actions-row">
          <button
            type="button"
            className="frv-btn frv-btn--primary"
            disabled={isBusy || !networkHealth.isOnline || !state.draft.file || !state.draft.title.trim()}
            onClick={() => startUpload()}
          >
            {isBusy ? <Loader2 className="frv-btn__spinner" size={16} /> : <UploadCloud size={16} />}
            {isBusy ? 'جاري الرفع...' : 'رفع الفيديو'}
          </button>

          {isBusy && (
            <button type="button" className="frv-btn frv-btn--danger" onClick={cancelUpload}>
              <XCircle size={16} />
              إلغاء
            </button>
          )}

          {(state.status === 'error' || state.status === 'paused_offline') && (
            <button
              type="button"
              className="frv-btn frv-btn--secondary"
              disabled={!networkHealth.isOnline}
              onClick={retryUpload}
            >
              <RefreshCw size={16} />
              إعادة المحاولة
            </button>
          )}

          {(state.status === 'success' || state.status === 'error' || state.status === 'paused_offline') && (
            <button type="button" className="frv-btn frv-btn--secondary" onClick={resetUpload}>
              رفع فيديو جديد
            </button>
          )}
        </div>
      </div>

      <div className="frv-upload-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            {selectedFolder && (
              <button
                type="button"
                className="frv-btn frv-btn--secondary"
                onClick={() => {
                  setSelectedFolder(null);
                  setPreviewVideoId(null);
                }}
              >
                <ArrowRight size={15} />
                كل المجلدات
              </button>
            )}
            <h3 style={{ margin: 0, fontSize: '1.05rem', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
              {selectedFolder && <FolderOpen size={18} color="#f97316" />}
              {selectedFolder ? `مجلد: ${selectedFolder} (${visibleVideos.length})` : `الفيديوهات المرفوعة للمراجعة النهائية (${videos.length})`}
            </h3>
            {selectedFolder && (
              <>
                <button
                  type="button"
                  className="frv-btn frv-btn--secondary"
                  disabled={busyVideoId === `folder:${selectedFolder}`}
                  onClick={() => handleRenameFolder(selectedFolder)}
                >
                  <Pencil size={14} />
                  إعادة تسمية المجلد
                </button>
                <button
                  type="button"
                  className="frv-btn frv-btn--danger"
                  disabled={busyVideoId === `folder:${selectedFolder}`}
                  onClick={() => handleDeleteFolder(selectedFolder)}
                >
                  <Trash2 size={14} />
                  حذف المجلد
                </button>
              </>
            )}
          </div>
          <div className="frv-multiview-toggle" role="group" aria-label="وضع العرض">
            <span style={{ fontSize: '0.8rem', color: '#64748b' }}>عرض:</span>
            <button
              type="button"
              className={`frv-btn frv-btn--ghost ${multiviewMode === 'list' ? 'frv-btn--primary' : ''}`}
              onClick={() => setMultiviewMode('list')}
              aria-pressed={multiviewMode === 'list'}
              title="قائمة"
            >
              <Layout size={15} />
            </button>
            <button
              type="button"
              className={`frv-btn frv-btn--ghost ${multiviewMode === 'split' ? 'frv-btn--primary' : ''}`}
              onClick={() => setMultiviewMode('split')}
              aria-pressed={multiviewMode === 'split'}
              title="مقسوم"
            >
              <ChevronLeft size={15} style={{ transform: 'rotate(90deg)' }} />
              <ChevronRight size={15} style={{ transform: 'rotate(-90deg)' }} />
            </button>
            <button
              type="button"
              className={`frv-btn frv-btn--ghost ${multiviewMode === 'grid' ? 'frv-btn--primary' : ''}`}
              onClick={() => setMultiviewMode('grid')}
              aria-pressed={multiviewMode === 'grid'}
              title="شبكة"
            >
              <Grid size={15} />
            </button>
          </div>
        </div>

        <form onSubmit={handleCreateFolder} style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.75rem', marginBottom: '0.75rem' }}>
          <input
            type="text"
            className="frv-input"
            style={{ flex: '1 1 220px', maxWidth: '340px' }}
            placeholder="اسم مجلد جديد (مثال: تكنولوجيا التعليم)..."
            value={newFolderName}
            disabled={isCreatingFolder}
            onChange={(e) => setNewFolderName(e.target.value)}
          />
          <button
            type="submit"
            className="frv-btn frv-btn--secondary"
            disabled={isCreatingFolder || !newFolderName.trim()}
          >
            <FolderPlus size={16} />
            {isCreatingFolder ? 'جاري الإنشاء...' : 'إنشاء مجلد'}
          </button>
        </form>

        {!selectedFolder && folders.length > 0 && (
          <div className="folders-grid-premium frv-folders-grid" style={{ marginBottom: visibleVideos.length > 0 ? '1.25rem' : 0 }}>
            {folders.map((folderName) => {
              const folderVideos = videos.filter((v) => v.groupFolder === folderName);
              const isDropActive = dragOverFolder === folderName;
              return (
                <div
                  key={folderName}
                  className={`frv-folder-drop-target ${isDropActive ? 'frv-folder-drop-target--active' : ''}`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    if (dragOverFolder !== folderName) setDragOverFolder(folderName);
                  }}
                  onDragLeave={() => {
                    if (dragOverFolder === folderName) setDragOverFolder(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOverFolder(null);
                    const id = e.dataTransfer.getData('text/plain') || draggedVideoId;
                    setDraggedVideoId(null);
                    if (id) void handleMoveVideoToFolder(id, folderName);
                  }}
                >
                  <FrostedFolderCard
                    title={folderName}
                    count={folderVideos.length}
                    files={folderVideos.map((v) => ({ id: v.id, name: v.title, size: v.fileSizeBytes }))}
                    onClick={() => {
                      setSelectedFolder(folderName);
                      updateDraft({ groupFolder: folderName });
                      setPreviewVideoId(null);
                    }}
                    onFileUpload={(files) => {
                      const file = files[0];
                      if (!file) return;
                      const baseName = file.name.replace(/\.[^/.]+$/, '');
                      updateDraft({
                        file,
                        title: state.draft.title.trim() ? state.draft.title : baseName,
                        groupFolder: folderName,
                      });
                      setSelectedFolder(folderName);
                    }}
                  />
                  <div className="frv-folder-actions">
                    <button
                      type="button"
                      className="frv-btn frv-btn--secondary"
                      disabled={busyVideoId === `folder:${folderName}`}
                      onClick={() => handleRenameFolder(folderName)}
                    >
                      <Pencil size={13} />
                      إعادة تسمية
                    </button>
                    <button
                      type="button"
                      className="frv-btn frv-btn--danger"
                      disabled={busyVideoId === `folder:${folderName}`}
                      onClick={() => handleDeleteFolder(folderName)}
                    >
                      <Trash2 size={13} />
                      حذف
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {isLoading ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#64748b' }}>
            <Loader2 className="animate-spin" size={18} />
            <span>جاري تحميل الفيديوهات...</span>
          </div>
        ) : loadError ? (
          <p role="alert" style={{ margin: 0, color: '#b91c1c', fontSize: '0.9rem' }}>
            {withoutLimitWords(loadError)}
          </p>
        ) : visibleVideos.length === 0 ? (
          <p style={{ margin: 0, color: '#64748b', fontSize: '0.9rem' }}>
            {selectedFolder ? `لا توجد فيديوهات داخل مجلد «${selectedFolder}» بعد.` : folders.length > 0 ? 'لا توجد فيديوهات خارج المجلدات.' : 'لا توجد فيديوهات مرفوعة بعد لخدمة المراجعة النهائية.'}
          </p>
        ) : (
          <>
            {multiviewMode === 'split' && previewVideoId && (
              <div className="frv-multiview-container frv-multiview-container--split">
                <div className="frv-multiview-panel">
                  <div className="frv-multiview-panel__header">
                    <h4 className="frv-multiview-panel__title">معاينة الفيديو</h4>
                    <button
                      type="button"
                      className="frv-btn frv-btn--ghost"
                      onClick={() => setPreviewVideoId(null)}
                      style={{ padding: '0.35rem 0.6rem' }}
                    >
                      <XCircle size={14} />
                    </button>
                  </div>
                  <div className="frv-multiview-panel__content" style={{ minHeight: '300px' }}>
                    <Suspense
                      fallback={
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#e2e8f0', fontSize: '0.82rem' }}>
                          <Loader2 className="animate-spin" size={20} style={{ marginLeft: '8px' }} />
                          جاري تحميل المشغل...
                        </div>
                      }
                    >
                      <ProtectedVideoPlayer
                        videoId={previewVideoId}
                        title={videos.find(v => v.id === previewVideoId)?.title || ''}
                        fallbackWatermark="Admin Preview"
                      />
                    </Suspense>
                  </div>
                </div>
                <div className="frv-multiview-panel">
                  <div className="frv-multiview-panel__header">
                    <h4 className="frv-multiview-panel__title">قائمة الفيديوهات</h4>
                  </div>
                  <div className="frv-multiview-panel__content">
                    <div className="frv-videos-grid">
                      {visibleVideos.map((video) => (
                        <article
                          key={video.id}
                          className={`frv-video-card ${previewVideoId === video.id ? 'frv-video-card--previewing' : ''}`}
                        >
                          <div className="frv-video-stage">
                            {previewVideoId === video.id ? (
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#64748b', fontSize: '0.85rem' }}>
                                يعرض في لوحة المعاينة ←
                              </div>
                            ) : (
                              <>
                                <div className="frv-video-preview-bg" />
                                <button
                                  type="button"
                                  className="frv-btn frv-btn--primary"
                                  style={{ position: 'relative', zIndex: 2, borderRadius: '999px' }}
                                  onClick={() => setPreviewVideoId(video.id)}
                                >
                                  <Play size={16} />
                                  معاينة
                                </button>
                              </>
                            )}
                          </div>

                          <div className="frv-video-body">
                            <h4 className="frv-video-title">{video.title}</h4>
                            {video.description && <p className="frv-video-desc">{video.description}</p>}
                            <div className="frv-video-meta">
                              <span>{formatBytes(video.fileSizeBytes)}</span>
                              <span>• {publishLabel(video)}</span>
                              <span>• {video.isPublic ? 'علني للكل' : 'للمشتركين فقط'}</span>
                            </div>
                            <div className="frv-actions-row" style={{ marginTop: '0.6rem' }}>
                              <button
                                type="button"
                                className="frv-btn frv-btn--secondary"
                                disabled={busyVideoId === video.id}
                                onClick={() => handleTogglePublish(video.id, video.isPublished)}
                              >
                                {video.isPublished ? <EyeOff size={15} /> : <Eye size={15} />}
                                {video.isPublished ? 'إخفاء' : 'نشر'}
                              </button>
                              <button
                                type="button"
                                className="frv-btn frv-btn--secondary"
                                disabled={busyVideoId === video.id}
                                onClick={() => handleTogglePublic(video.id, Boolean(video.isPublic))}
                                title={video.isPublic ? 'قصر على المشتركين فقط' : 'فتح للجميع (مشترك أو غير مشترك)'}
                              >
                                {video.isPublic ? <Lock size={15} /> : <Globe size={15} />}
                                {video.isPublic ? 'للمشتركين' : 'علني للكل'}
                              </button>
                              <button
                                type="button"
                                className="frv-btn frv-btn--danger"
                                disabled={busyVideoId === video.id}
                                onClick={() => handleDeleteVideo(video.id, video.title)}
                              >
                                <Trash2 size={15} />
                                حذف
                              </button>
                            </div>
                            {folders.length > 0 && (
                              <div style={{ marginTop: '0.45rem' }}>
                                <select
                                  className="frv-input"
                                  style={{ padding: '0.3rem 0.5rem', fontSize: '0.8rem' }}
                                  value={video.groupFolder || ''}
                                  disabled={busyVideoId === video.id}
                                  onChange={(e) => handleMoveVideoToFolder(video.id, e.target.value)}
                                >
                                  <option value="">خارج المجلدات</option>
                                  {folders.map((f) => (
                                    <option key={f} value={f}>{f}</option>
                                  ))}
                                </select>
                              </div>
                            )}
                          </div>
                        </article>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {(multiviewMode === 'list' || multiviewMode === 'grid') && (
              <div className={`frv-videos-grid ${multiviewMode === 'grid' ? 'frv-videos-grid--compact' : ''}`}>
                {visibleVideos.map((video) => (
                  <article
                    key={video.id}
                    draggable={!selectedFolder && folders.length > 0}
                    onDragStart={(e) => {
                      e.dataTransfer.setData('text/plain', video.id);
                      e.dataTransfer.effectAllowed = 'move';
                      setDraggedVideoId(video.id);
                    }}
                    onDragEnd={() => {
                      setDraggedVideoId(null);
                      setDragOverFolder(null);
                    }}
                    className={`frv-video-card ${previewVideoId === video.id ? 'frv-video-card--previewing' : ''} ${draggedVideoId === video.id ? 'frv-video-card--dragging' : ''}`}
                  >
                    <div className="frv-video-stage">
                      {previewVideoId === video.id ? (
                        <Suspense
                          fallback={
                            <div style={{ color: '#e2e8f0', fontSize: '0.82rem' }}>
                              جاري تحميل المشغل...
                            </div>
                          }
                        >
                          <ProtectedVideoPlayer
                            videoId={video.id}
                            title={video.title}
                            fallbackWatermark="Admin Preview"
                          />
                        </Suspense>
                      ) : (
                        <>
                          <div className="frv-video-preview-bg" />
                          <button
                            type="button"
                            className="frv-btn frv-btn--primary"
                            style={{ position: 'relative', zIndex: 2, borderRadius: '999px' }}
                            onClick={() => setPreviewVideoId(video.id)}
                          >
                            <Play size={16} />
                            معاينة
                          </button>
                        </>
                      )}
                    </div>

                    <div className="frv-video-body">
                      <h4 className="frv-video-title">{video.title}</h4>
                      {video.description && <p className="frv-video-desc">{video.description}</p>}
                      <div className="frv-video-meta">
                        <span>{formatBytes(video.fileSizeBytes)}</span>
                        <span>• {publishLabel(video)}</span>
                        <span>• {video.isPublic ? 'علني للكل' : 'للمشتركين فقط'}</span>
                      </div>
                      <div className="frv-card-actions">
                        <button
                          type="button"
                          className="frv-btn frv-btn--secondary"
                          disabled={busyVideoId === video.id}
                          onClick={() => handleTogglePublish(video.id, video.isPublished)}
                        >
                          {video.isPublished ? <EyeOff size={15} /> : <Eye size={15} />}
                          {video.isPublished ? 'إخفاء' : 'نشر'}
                        </button>
                        <button
                          type="button"
                          className="frv-btn frv-btn--secondary"
                          disabled={busyVideoId === video.id}
                          onClick={() => handleTogglePublic(video.id, Boolean(video.isPublic))}
                          title={video.isPublic ? 'قصر على المشتركين فقط' : 'فتح للجميع (مشترك أو غير مشترك)'}
                        >
                          {video.isPublic ? <Lock size={15} /> : <Globe size={15} />}
                          {video.isPublic ? 'للمشتركين' : 'علني للكل'}
                        </button>
                        <button
                          type="button"
                          className="frv-btn frv-btn--secondary"
                          disabled={busyVideoId === video.id}
                          onClick={() => handleRenameVideo(video.id, video.title)}
                        >
                          <Pencil size={15} />
                          إعادة تسمية
                        </button>
                        <button
                          type="button"
                          className="frv-btn frv-btn--danger"
                          disabled={busyVideoId === video.id}
                          onClick={() => handleDeleteVideo(video.id, video.title)}
                        >
                          <Trash2 size={15} />
                          حذف
                        </button>
                      </div>
                      {folders.length > 0 && (
                        <div style={{ marginTop: '0.45rem' }}>
                          <select
                            className="frv-input"
                            style={{ padding: '0.3rem 0.5rem', fontSize: '0.8rem' }}
                            value={video.groupFolder || ''}
                            disabled={busyVideoId === video.id}
                            onChange={(e) => handleMoveVideoToFolder(video.id, e.target.value)}
                          >
                            <option value="">خارج المجلدات</option>
                            {folders.map((f) => (
                              <option key={f} value={f}>{f}</option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default FinalReviewVideosTab;