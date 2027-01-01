import React from 'react';
import { ArrowRight } from 'lucide-react';
import FinalReviewVideosSection from '../components/videos/FinalReviewVideosSection';
import { FINAL_REVIEW_SERVICE_ID } from '../modules/finalReviewVideos/domain/constants';
import '../styles/VideoLibraryPage.css';

interface StudentVideosPageProps {
  onBack: () => void;
}

const StudentVideosPage: React.FC<StudentVideosPageProps> = ({ onBack }) => (
  <main className="vl-page">
    <div className="vl-top">
      <div>
        <h1>فيديوهات المراجعة النهائية</h1>
        <p>اشتراك واحد بيفتح كل الفيديوهات، القديم والجديد.</p>
      </div>
      <button type="button" className="vl-home" onClick={onBack}>
        <ArrowRight size={17} /> الرئيسية
      </button>
    </div>
    <FinalReviewVideosSection serviceId={FINAL_REVIEW_SERVICE_ID} />
  </main>
);

export default StudentVideosPage;
