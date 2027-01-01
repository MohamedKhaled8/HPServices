import React, { Suspense, useEffect, useState } from 'react';
import { ArrowRight, CheckCircle2, Loader2, Lock, Video } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useFinalReviewVideos } from '../../modules/finalReviewVideos/application/useFinalReviewVideos';
import { canPlayFinalReviewCatalogVideo } from '../../modules/finalReviewVideos/domain/accessPolicy';
import { FINAL_REVIEW_SERVICE_ID } from '../../modules/finalReviewVideos/domain/constants';
import { installFinalReviewDevAccessGuards } from '../../modules/finalReviewVideos/domain/devAccessGuards';
import type { FinalReviewVideoCatalogItem } from '../../modules/finalReviewVideos/domain/types';
import { useWatchHistory } from '../../modules/finalReviewVideos/infrastructure/watchStorage';
import { primeFolderExams } from '../../modules/exams/infrastructure/folderExamsCache';
import { toErrorMessage } from '../../utils/errorMessage';
import { FolderExamsDropdown } from '../exams/FolderExamsDropdown';
import { useFolderExams } from '../exams/useFolderExam';
import { VideoFolders } from './VideoFolders';
import { VideoWatch } from './VideoWatch';
import '../../styles/FinalReviewVideos.css';
import '../../styles/VideoLibraryPage.css';

const StudentExamModal = React.lazy(() => import('../exams/StudentExamModal').then((m) => ({ default: m.StudentExamModal })));
const StudentMyAttemptsModal = React.lazy(() => import('../exams/StudentMyAttemptsModal').then((m) => ({ default: m.StudentMyAttemptsModal })));

/** Where videos outside every folder are shown. */
const OTHER_VIDEOS = 'فيديوهات تانية';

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

  // The open folder is in the address, so the phone's back button returns to the folders.
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const history = useWatchHistory();
  const [startWith, setStartWith] = useState<string | undefined>();
  const [activeExamId, setActiveExamId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);

  const entries = [
    ...folders.map((name) => ({ name, items: videos.filter((v) => v.groupFolder?.trim() === name) })),
    { name: OTHER_VIDEOS, items: videos.filter((v) => !v.groupFolder?.trim()) },
  ].filter((entry) => entry.items.length > 0);
  const openFolder = entries.find((entry) => entry.name === params.get('folder'));
  const { folderExams, loadingFolderExams } = useFolderExams(openFolder?.name ?? null);

  const canPlay = (video: FinalReviewVideoCatalogItem) => canPlayFinalReviewCatalogVideo(video, access);
  const canAccessFolderExams = access.isAuthenticated && (access.isUnlocked || Boolean(openFolder?.items.some(canPlay)));

  const open = (name: string, videoId?: string) => {
    setStartWith(videoId);
    setParams({ folder: name });
    window.scrollTo({ top: 0 });
  };

  if (isLoading) {
    return (
      <section className="vl" aria-label="الفيديوهات" aria-busy="true">
        <ul className="vl-folders">
          {[1, 2, 3].map((n) => (
            <li key={n} className="vl-folder vl-folder--loading" />
          ))}
        </ul>
      </section>
    );
  }

  if (loadError || videos.length === 0) {
    return (
      <section className="vl" aria-label="الفيديوهات">
        <div className="vl-empty">
          <Video size={32} aria-hidden="true" />
          <h2>{loadError ? 'الفيديوهات مش راضية تفتح' : 'لسه مفيش فيديوهات'}</h2>
          <p>
            {loadError
              ? toErrorMessage(loadError, 'تعذر تحميل قائمة فيديوهات المراجعة النهائية.')
              : 'أول ما ينزل فيديو هتلاقيه هنا.'}
          </p>
        </div>
      </section>
    );
  }

  return (
    <section className="vl" aria-label="الفيديوهات" onContextMenu={(e) => e.preventDefault()}>
      <header className="vl-head">
        {openFolder && (
          <button type="button" className="vl-back" onClick={() => setParams({})} aria-label="ارجع لكل المواد">
            <ArrowRight size={20} />
          </button>
        )}
        <h2>{openFolder ? openFolder.name : 'المواد'}</h2>
        {access.isUnlocked && !openFolder && (
          <span className="vl-active">
            <CheckCircle2 size={15} /> اشتراكك مفعّل
          </span>
        )}
        {openFolder && canAccessFolderExams && (folderExams.length > 0 || loadingFolderExams) && (
          <FolderExamsDropdown exams={folderExams} loading={loadingFolderExams} onSelectExam={setActiveExamId} onOpenHistory={() => setHistoryOpen(true)} />
        )}
      </header>

      {!access.isUnlocked && (
        <div className="vl-notice" role="status">
          {isCheckingAccess ? <Loader2 className="animate-spin" size={20} /> : <Lock size={20} />}
          <span>{isCheckingAccess ? 'بنتأكد من اشتراكك...' : lockedMessage}</span>
          {!isCheckingAccess && access.reason === 'not_subscribed' && (
            <button type="button" onClick={() => navigate(`/service/${FINAL_REVIEW_SERVICE_ID}`)}>
              اشترك
            </button>
          )}
        </div>
      )}

      {openFolder ? (
        <VideoWatch
          key={openFolder.name}
          videos={openFolder.items}
          history={history}
          startWith={startWith}
          canPlay={canPlay}
          isChecking={isCheckingAccess}
          lockedMessage={lockedMessage}
          studentWatermark={studentWatermark}
        />
      ) : (
        <VideoFolders folders={entries} history={history} canPlay={canPlay} onOpen={open} />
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
