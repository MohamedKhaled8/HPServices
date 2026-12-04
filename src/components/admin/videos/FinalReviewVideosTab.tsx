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
} from 'lucide-react';
import { useStudent } from '../../../context';
import { useVideoUploadMachine } from '../../../modules/finalReviewVideos/application/useVideoUploadMachine';
import { useFinalReviewVideos } from '../../../modules/finalReviewVideos/application/useFinalReviewVideos';
import {
  FINAL_REVIEW_ACCEPTED_VIDEO_EXTENSIONS,
  FINAL_REVIEW_SERVICE_ID,
  FINAL_REVIEW_VIDEOS_FOLDER_NAME,
} from '../../../modules/finalReviewVideos/domain/constants';
import { defaultFinalReviewVideosRepository } from '../../../modules/finalReviewVideos/infrastructure/finalReviewVideosRepository';
import { defaultGoogleDriveVideoStorage } from '../../../modules/finalReviewVideos/infrastructure/googleDriveVideosStorage';
import '../../../styles/FinalReviewVideos.css';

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

const STATUS_LABELS: Record<string, string> = {
  idle: 'جاهز للرفع',
  checking_folder: `جاري التحقق من مجلد «${FINAL_REVIEW_VIDEOS_FOLDER_NAME}» على Google Drive...`,
  uploading: 'جاري رفع الفيديو إلى Google Drive...',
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

  const { videos, isLoading } = useFinalReviewVideos({
    serviceId: FINAL_REVIEW_SERVICE_ID,
    includeUnpublished: true,
  });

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

  const handleDeleteVideo = async (videoId: string, title: string) => {
    if (!window.confirm(`هل أنت متأكد من حذف الفيديو "${title}" نهائياً؟`)) return;
    setBusyVideoId(videoId);
    try {
      const driveFileId = await defaultFinalReviewVideosRepository.deleteVideoRecord(videoId);
      if (driveFileId) {
        await defaultGoogleDriveVideoStorage.deleteVideo(driveFileId);
      }
      if (previewVideoId === videoId) setPreviewVideoId(null);
      showAlert('تم الحذف', 'تم حذف الفيديو من قاعدة البيانات وGoogle Drive.', 'success');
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
                {state.errorMessage}
              </div>
            )}
            {state.status === 'success' && (
              <div style={{ color: '#047857', fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <CheckCircle2 size={16} />
                تم رفع الفيديو داخل مجلد «{FINAL_REVIEW_VIDEOS_FOLDER_NAME}» وربطه بخدمة المراجعة النهائية.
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
          <h3 style={{ margin: 0, fontSize: '1.05rem', color: '#0f172a' }}>
            الفيديوهات المرفوعة للمراجعة النهائية ({videos.length})
          </h3>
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

        {isLoading ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#64748b' }}>
            <Loader2 className="animate-spin" size={18} />
            <span>جاري تحميل الفيديوهات...</span>
          </div>
        ) : videos.length === 0 ? (
          <p style={{ margin: 0, color: '#64748b', fontSize: '0.9rem' }}>
            لا توجد فيديوهات مرفوعة بعد لخدمة المراجعة النهائية.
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
                      {videos.map((video) => (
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
                              <span>• {video.isPublished ? 'منشور للطلاب' : 'مخفي'}</span>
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
                {videos.map((video) => (
                  <article
                    key={video.id}
                    className={`frv-video-card ${previewVideoId === video.id ? 'frv-video-card--previewing' : ''}`}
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
                        <span>• {video.isPublished ? 'منشور للطلاب' : 'مخفي'}</span>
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