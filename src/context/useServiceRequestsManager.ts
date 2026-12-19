import { useState, useEffect, useMemo, useRef } from 'react';
import type { ServiceRequest, StudentData } from '../types';
import {
  subscribeToServiceRequests,
  recordStudentRequestIndex,
  addServiceRequest as addServiceRequestToFirebase,
  type AdminRole
} from '../services/firebaseService';
import {
  planRequestWatch,
  requestWatchKey,
  servicesWithRequests,
  type RequestWatchPlan
} from '../modules/studentRequests/requestIndex';
import { logger } from '../utils/logger';

export const useServiceRequestsManager = (
  student: StudentData | null,
  adminRole: AdminRole
) => {
  const [serviceRequests, setServiceRequests] = useState<ServiceRequest[]>([]);
  const studentId = student?.id;
  const indexFields = student as { requestServiceIds?: unknown; requestIndexCheckedAt?: unknown } | null;
  const watchKey = requestWatchKey(planRequestWatch(indexFields, Date.now()));
  const plan = useMemo<RequestWatchPlan>(
    () => (watchKey === 'all' ? { mode: 'all' } : { mode: 'indexed', serviceIds: watchKey.slice('indexed:'.length).split(',').filter(Boolean) }),
    [watchKey]
  );
  const hasIndexRef = useRef(false);
  hasIndexRef.current = Array.isArray(indexFields?.requestServiceIds);

  useEffect(() => {
    if (!studentId || adminRole !== 'student') {
      setServiceRequests([]);
      return;
    }

    const unsubscribe = subscribeToServiceRequests(
      studentId,
      (requests) => setServiceRequests(requests),
      plan.mode === 'all'
        ? {
            onInitialLoad: ({ complete, requests }) => {
              // Only a scan where every service answered may build the index; a partial one would hide requests.
              if (!complete) return;
              recordStudentRequestIndex(studentId, servicesWithRequests(requests), hasIndexRef.current)
                .catch((e) => logger.warn('request index not saved:', e?.message || e));
            }
          }
        : { serviceIds: plan.serviceIds }
    );

    return () => unsubscribe();
  }, [studentId, adminRole, plan]);

  const addServiceRequest = async (request: ServiceRequest) => {
    try {
      await addServiceRequestToFirebase(request);
    } catch (error) {
      console.error('Error adding service request:', error);
      throw error;
    }
  };

  const updateServiceRequest = (id: string, updatedData: Partial<ServiceRequest>) => {
    setServiceRequests((prev) =>
      prev.map((req) => (req.id === id ? { ...req, ...updatedData } : req))
    );
  };

  const getServiceRequest = (id: string) => {
    return serviceRequests.find((req) => req.id === id);
  };

  return {
    serviceRequests,
    setServiceRequests,
    addServiceRequest,
    updateServiceRequest,
    getServiceRequest
  };
};
