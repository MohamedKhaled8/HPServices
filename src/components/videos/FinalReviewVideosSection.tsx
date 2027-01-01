import React, { Suspense, useEffect, useState } from 'react';
import { Lock, Video, Loader2, CheckCircle2, ArrowRight } from 'lucide-react';
import { useFinalReviewVideos } from '../../modules/finalReviewVideos/application/useFinalReviewVideos';
import { canPlayFinalReviewCatalogVideo } from '../../modules/finalReviewVideos/domain/accessPolicy';
import { FINAL_REVIEW_SERVICE_ID } from '../../modules/finalReviewVideos/domain/constants';
import { installFinalReviewDevAccessGuards } from '../../modules/finalReviewVideos/domain/devAccessGuards';
import { primeFolderExams } from '../../modules/exams/infrastructure/folderExamsCache';
import { FrostedFolderCard } from '../../page/assignments/components/common/FrostedFolderCard';
import { toErrorMessage } from '../../utils/errorMessage';
import { FolderExamsDropdown } from '../exams/FolderExamsDropdown';
import { useFolderExams } from '../exams/useFolderExam';
import { FinalReviewVideoCard } from './FinalReviewVideoCard';
import '../../styles/AssignmentsManagementPage.css';
import '../../styles/FinalReviewVideos.css';

const StudentExamModal = React.lazy(() => import('../exams/StudentExamModal').then((m) => ({ default: m.StudentExamModal })));
const StudentMyAttemptsModal = React.lazy(() => import('../exams/StudentMyAttemptsModal').then((m) => ({ default: m.StudentMyAttemptsModal })));

interface FinalReviewVideosSectionProps {
  serviceId: string;
}

const FinalReviewVideosSection: React.FC<FinalReviewVideosSectionProps> = ({ serviceId }) => {
  if (String(serviceId) !== FINAL_REVIEW_SERVICE_ID) return null;

  const { videos, folders, isLoading, loadError, access, isCheckingAccess, lockedMessage, studentWatermark } =
    useFinalReviewVideos({ serviceId: FINAL_REVIEW_SERVICE_ID });

  // Warm the exams index for every final-review folder as soon as the catalog is
  // rendered, so the "ابدأ الاختبار" button is already visible without a late fetch.
  useEffect(() => {
    if (!access.isAuthenticated) return;
    void primeFolderExams();
  }, [access.isAuthenticated]);

  // Dev-only hardened access (DevTools / context menu) for exams & final-review videos.
  useEffect(() => {
    const cleanup = installFinalReviewDevAccessGuards();
    return cleanup;
  }, []);

  const [activeVideoId, setActiveVideoId] = useState<string | null>(null);
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [activeExamId, setActiveExamId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const { folderExams, loadingFolderExams } = useFolderExams(selectedFolder);

  const activeFolders = folders
    .map((folderName) => ({ name: folderName, items: videos.filter((v) => v.groupFolder === folderName) }))
    .filter((entry) => entry.items.length > 0);

  const visibleVideos = selectedFolder
    ? videos.filter((v) => v.groupFolder === selectedFolder)
    : activeFolders.length > 0
      ? videos.filter((v) => !v.groupFolder)
      : videos;

  const canAccessFolderExams = access.isAuthenticated && (access.isUnlocked || visibleVideos.some((v) => canPlayFinalReviewCatalogVideo(v, access)));
  if (isLoading) {
    return (
      <section className="form-section frv-container" aria-label="فيديوهات المراجعة النهائية">
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#475569' }}>
          <Loader2 className="animate-spin" size={18} />
          <span>جاري تحميل فيديوهات المراجعة النهائية...</span>
        </div>
      </section>
    );
  }

  if (loadError) {
    return (
      <section className="form-section frv-container">
        <div style={{ color: '#b91c1c', fontSize: '0.9rem' }}>
          {toErrorMessage(loadError, 'تعذر تحميل قائمة فيديوهات المراجعة النهائية.')}
        </div>
      </section>
    );
  }

  if (videos.length === 0) {
    return (
      <section className="form-section frv-container" aria-label="فيديوهات المراجعة النهائية">
        <div style={{ textAlign: 'center', padding: '48px 20px', background: '#fff', borderRadius: '16px', border: '1px solid #e2e8f0', color: '#64748b' }}>
          <Video size={36} color="#94a3b8" style={{ margin: '0 auto 12px' }} />
          <h3 style={{ margin: '0 0 6px', fontSize: '1.05rem', color: '#1e293b' }}>لا توجد فيديوهات متاحة حالياً</h3>
          <p style={{ margin: 0, fontSize: '0.9rem' }}>ستظهر فيديوهات المراجعة النهائية هنا فور إضافتها من الإدارة.</p>
        </div>
      </section>
    );
  }

  return (
    <section className="form-section frv-container" aria-label="فيديوهات المراجعة النهائية" onContextMenu={(e) => e.preventDefault()}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          {selectedFolder && (
            <button type="button" className="frv-btn frv-btn--secondary" onClick={() => { setSelectedFolder(null); setActiveVideoId(null); }}>
              <ArrowRight size={15} /> كل المجلدات
            </button>
          )}
          <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Video size={20} color="#f97316" />
            {selectedFolder ? `مجلد: ${selectedFolder}` : 'فيديوهات المراجعة النهائية'}
          </h2>
          {selectedFolder && canAccessFolderExams && (folderExams.length > 0 || loadingFolderExams) && (
            <FolderExamsDropdown exams={folderExams} loading={loadingFolderExams} onSelectExam={setActiveExamId} onOpenHistory={() => setHistoryOpen(true)} />
          )}
        </div>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '0.8rem', fontWeight: 600, color: access.isUnlocked ? '#047857' : '#9a3412', background: access.isUnlocked ? '#d1fae5' : '#ffedd5', padding: '4px 10px', borderRadius: '999px' }}>
          {access.isUnlocked ? <CheckCircle2 size={14} /> : <Lock size={14} />}
          {access.isUnlocked ? 'مفعل لحسابك' : isCheckingAccess ? 'بنتأكد من اشتراكك...' : 'اشتراك واحد بيفتح كل الفيديوهات'}
        </span>
      </div>

      {!selectedFolder && activeFolders.length > 0 && (
        <div className="folders-grid-premium frv-folders-grid" style={{ marginTop: '0.5rem', marginBottom: visibleVideos.length > 0 ? '1.25rem' : 0 }}>
          {activeFolders.map((folder) => (
            <FrostedFolderCard
              key={folder.name}
              title={folder.name}
              count={folder.items.length}
              showAddButton={false}
              files={folder.items.map((v) => ({ id: v.id, name: v.title, size: v.fileSizeBytes }))}
              onClick={() => { setSelectedFolder(folder.name); setActiveVideoId(null); }}
            />
          ))}
        </div>
      )}

      {visibleVideos.length > 0 && (
        <div className={`frv-videos-grid ${visibleVideos.length === 1 ? 'frv-videos-grid--single' : ''}`}>
          {visibleVideos.map((video) => {
            const isVideoUnlocked = canPlayFinalReviewCatalogVideo(video, access);
            return (
              <FinalReviewVideoCard
                key={video.id}
                video={video}
                isUnlocked={isVideoUnlocked}
                isChecking={isCheckingAccess}
                isPlaying={isVideoUnlocked && activeVideoId === video.id}
                lockedMessage={lockedMessage}
                studentWatermark={studentWatermark}
                onPlay={() => setActiveVideoId(video.id)}
              />
            );
          })}
        </div>
      )}

      {activeExamId && (
        <Suspense fallback={null}>
          <StudentExamModal examId={activeExamId} onClose={() => setActiveExamId(null)} />
        </Suspense>
      )}
      {historyOpen && (
        <Suspense fallback={null}>
          <StudentMyAttemptsModal onClose={() => setHistoryOpen(false)} />
        </Suspense>
      )}
    </section>
  );
};

export default FinalReviewVideosSection;
