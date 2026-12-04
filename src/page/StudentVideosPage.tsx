import React from 'react';
import { ArrowRight, Video } from 'lucide-react';
import FinalReviewVideosSection from '../components/videos/FinalReviewVideosSection';
import { FINAL_REVIEW_SERVICE_ID } from '../modules/finalReviewVideos/domain/constants';
import '../styles/DashboardPage.css';

interface StudentVideosPageProps {
  onBack: () => void;
}

const StudentVideosPage: React.FC<StudentVideosPageProps> = ({ onBack }) => {
  return (
    <div className="dashboard-page" style={{ minHeight: '100vh', background: '#f8fafc', paddingBottom: '48px' }}>
      <div
        className="page-header-simple"
        style={{
          background: 'white',
          padding: '20px 30px',
          boxShadow: '0 2px 10px rgba(0,0,0,0.05)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: '30px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '15px' }}>
          <div
            style={{
              background: '#FFF7ED',
              padding: '10px',
              borderRadius: '10px',
              color: '#F97316',
            }}
          >
            <Video size={24} />
          </div>
          <div>
            <h1 style={{ margin: 0, fontSize: '20px', color: '#1E293B' }}>برنامج المراجعة النهائية</h1>
            <p style={{ margin: '5px 0 0 0', fontSize: '13px', color: '#64748B' }}>
              فيديوهات المراجعة النهائية للمشتركين الموافق عليهم
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onBack}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            padding: '8px 16px',
            border: '1px solid #E2E8F0',
            borderRadius: '8px',
            background: 'white',
            cursor: 'pointer',
            fontSize: '14px',
            fontWeight: 500,
            color: '#64748B',
          }}
        >
          <ArrowRight size={16} />
          رجوع
        </button>
      </div>

      <div style={{ maxWidth: '1080px', margin: '0 auto', padding: '0 20px' }}>
        <FinalReviewVideosSection serviceId={FINAL_REVIEW_SERVICE_ID} />
      </div>
    </div>
  );
};

export default StudentVideosPage;
