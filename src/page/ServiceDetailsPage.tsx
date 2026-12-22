import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useStudent } from '../context';
import { SERVICES, STATEMENT_ENROLLMENT_PRICE } from '../constants/services';
import { ServiceRequest, UploadedFile, ServiceSettings, StudentData } from '../types';
import { updateStudentData, subscribeToServiceSettings, subscribeToAdminPreferences, subscribeToBookServiceConfig, subscribeToFeesServiceConfig, subscribeToAssignmentsServiceConfig, subscribeToCertificatesServiceConfig, subscribeToDigitalTransformationConfig, subscribeToFinalReviewConfig, subscribeToGraduationProjectConfig, subscribeToStatementEnrollmentConfig } from '../services/firebaseService';
import { BookServiceConfig, FeesServiceConfig, AssignmentsServiceConfig, CertificatesServiceConfig, CertificateItem, DigitalTransformationConfig, FinalReviewConfig, GraduationProjectConfig, StatementEnrollmentConfig } from '../types';
import { calculateTrack, getAvailableTracks, normalizeTrackName } from '../utils/trackUtils';
import { ArrowRight, Edit2, AlertCircle, Pencil, Loader2, Award, CheckCircle, FileText, Trash2, Plus, UploadCloud } from 'lucide-react';
import FileUpload from '../components/FileUpload';
import { logger } from '../utils/logger';
import { areAssignmentsMutuallyExclusive } from '../utils/assignmentClassifier';
import { getServicePaymentNumber } from '../utils/servicePaymentNumber';
import RetakeModulesPicker from '../modules/digitalTransformation/presentation/RetakeModulesPicker';
import OwnAccountFields from '../modules/digitalTransformation/presentation/OwnAccountFields';
import { OWN_ACCOUNT_KEYS, ownAccountProblems, ownCuitAccount } from '../modules/digitalTransformation/domain/ownAccount';
import {
    RETAKE_CHOICE,
    digitalTransformationTotal,
    isRetakeChoice,
    normalizeRetakeModules,
    retakeModulePrice,
    retakeProblems
} from '../modules/digitalTransformation/domain/retake';
import '../styles/ServiceDetailsPage.css';

/** واتساب متابعة الطلب بعد التقديم — الرقم: +20 10 50889596 */
const POST_SUBMIT_WHATSAPP_MSISDN = '201050889596';

interface ServiceDetailsPageProps {
    serviceId: string;
    onBack: () => void;
    onSubmitSuccess: () => void;
}

const ServiceDetailsPage: React.FC<ServiceDetailsPageProps> = ({
    serviceId,
    onBack,
    onSubmitSuccess
}) => {
    const { student, addServiceRequest, setStudent, serviceRequests } = useStudent();
    const service = SERVICES.find(s => s.id === serviceId);

    const [serviceData, setServiceData] = useState<Record<string, any>>({});
    const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<string>('');
    const [transferPhoneNumber, setTransferPhoneNumber] = useState<string>('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [submitMessage, setSubmitMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
    const [editableFields, setEditableFields] = useState<Record<string, boolean>>({});
    const [receiptFiles, setReceiptFiles] = useState<UploadedFile[]>([]);
    const [idCardFiles, setIdCardFiles] = useState<UploadedFile[]>([]);
    const [uploadProgress, setUploadProgress] = useState<{ uploading: boolean; progress: number }>({ uploading: false, progress: 0 });
    const [bookConfig, setBookConfig] = useState<BookServiceConfig | null>(null);
    const [feesConfig, setFeesConfig] = useState<FeesServiceConfig | null>(null);
    const [assignmentsConfig, setAssignmentsConfig] = useState<AssignmentsServiceConfig | null>(null);
    const [selectedAssignments, setSelectedAssignments] = useState<string[]>([]);
    const [certificatesConfig, setCertificatesConfig] = useState<CertificatesServiceConfig | null>(null);
    const [selectedCertificate, setSelectedCertificate] = useState<CertificateItem | null>(null);
    const [digitalTransformationConfig, setDigitalTransformationConfig] = useState<DigitalTransformationConfig | null>(null);
    const [finalReviewConfig, setFinalReviewConfig] = useState<FinalReviewConfig | null>(null);
    const [graduationProjectConfig, setGraduationProjectConfig] = useState<GraduationProjectConfig | null>(null);
    const [statementEnrollmentConfig, setStatementEnrollmentConfig] = useState<StatementEnrollmentConfig | null>(null);
    const [showCopyToast, setShowCopyToast] = useState(false);
    const [serviceSettings, setServiceSettings] = useState<ServiceSettings>({});
    const [requireRouteReg, setRequireRouteReg] = useState(false);
    const [wantsMalazem, setWantsMalazem] = useState(false);
    const [missingFieldNames, setMissingFieldNames] = useState<string[]>([]);

    // Digital transformation (service 7): a module retake pays per module instead of the type's price.
    const isDtRetake = service?.id === '7' && isRetakeChoice(serviceData.exam_language);
    const dtSelectedType = digitalTransformationConfig?.transformationTypes.find(t => t.id === serviceData.transformation_type);
    const dtTotal = digitalTransformationTotal({
        trainingChoice: serviceData.exam_language,
        typePrice: dtSelectedType?.price || 0,
        retakeModules: serviceData.retake_modules,
        modulePrice: retakeModulePrice(digitalTransformationConfig),
        wantsMalazem
    });
    const [formAttempted, setFormAttempted] = useState(false);
    const [englishNameWarning, setEnglishNameWarning] = useState(false);

    useEffect(() => {
        const unsubscribe = subscribeToServiceSettings(setServiceSettings);
        return () => unsubscribe();
    }, []);

    useEffect(() => {
        const unsub = subscribeToAdminPreferences((p) => setRequireRouteReg(!!p?.requireRouteRegistration));
        return unsub;
    }, []);

    const routeGateSatisfied =
        student?.routeRegistrationCompleted === true ||
        serviceRequests.some(r => String(r.serviceId) === '1');

    useEffect(() => {
        if (!student?.id || !service) return;
        if (serviceId === '1') return;
        if (!requireRouteReg) return;
        if (routeGateSatisfied) return;
        try {
            sessionStorage.setItem('route_gate_snackbar', '1');
        } catch {
            // ignore
        }
        onBack();
    }, [student?.id, serviceId, service, requireRouteReg, routeGateSatisfied, onBack]);

    const getDisabledFields = (serviceId: string) => {
        const setting = serviceSettings[serviceId];
        if (typeof setting === 'object' && setting !== null && setting.disabledFields) {
            return setting.disabledFields;
        }
        return [];
    };

    const disabledFields = getDisabledFields(serviceId);
    const setting = serviceSettings[serviceId];
    const isActive = typeof setting === 'boolean' ? setting : (setting?.active !== false);

    // Scroll to top and reset state when service changes
    useEffect(() => {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        setReceiptFiles([]);
        setSelectedPaymentMethod('');
        setTransferPhoneNumber('');
        setSubmitMessage(null);
        setFormAttempted(false);
        setMissingFieldNames([]);
    }, [serviceId]);

    // Lock scroll when uploading
    useEffect(() => {
        if (uploadProgress.uploading) {
            document.body.style.overflow = 'hidden';
            document.body.style.height = '100vh'; // Force body height to prevent jump
        } else {
            document.body.style.overflow = '';
            document.body.style.height = '';
        }
        return () => {
            document.body.style.overflow = '';
            document.body.style.height = '';
        };
    }, [uploadProgress.uploading]);

    // Load service configs with realtime Firestore subscriptions
    useEffect(() => {
        if (!service?.id) return;

        if (service.id === '3') {
            const unsub = subscribeToBookServiceConfig((config) => {
                if (config) {
                    setBookConfig(config);
                } else {
                    setBookConfig({
                        serviceName: 'شحن الكتب الدراسية',
                        prices: { '1': 1750, '2': 3440, '3': 5160, '4': 6820, '5': 8450, '6': 10200, '7': 11885, '8': 13580, '9': 15210, '10': 16900 },
                        paymentMethods: { instaPay: '', cashWallet: '' }
                    });
                }
            });
            return unsub;
        }

        if (service.id === '4' || service.id === '2' || service.id === '10' || service.id === '11') {
            const unsub = subscribeToFeesServiceConfig((config) => {
                if (config) {
                    setFeesConfig(config);
                } else {
                    setFeesConfig({ prices: {}, paymentMethods: { instaPay: '', cashWallet: '' } });
                }
            });
            return unsub;
        }

        if (service.id === '5') {
            const unsub = subscribeToAssignmentsServiceConfig((config) => {
                if (config) {
                    setAssignmentsConfig(config);
                }
            });
            return unsub;
        }

        if (service.id === '6') {
            const unsub = subscribeToCertificatesServiceConfig((config) => {
                if (config) {
                    logger.log('Setting certificates config in ServiceDetailsPage:', config.certificates?.length || 0, 'certificates');
                    setCertificatesConfig(config);
                } else {
                    logger.log('No certificates config found in ServiceDetailsPage');
                    setCertificatesConfig(null);
                }
            });
            return unsub;
        }

        if (service.id === '7') {
            const unsub = subscribeToDigitalTransformationConfig((config) => {
                if (config) {
                    logger.log('Setting digital transformation config in ServiceDetailsPage:', config.transformationTypes?.length || 0, 'types');
                    setDigitalTransformationConfig(config);
                } else {
                    setDigitalTransformationConfig(null);
                }
            });
            return unsub;
        }

        if (service.id === '8') {
            const unsub = subscribeToFinalReviewConfig((config) => {
                if (config) {
                    setFinalReviewConfig(config);
                } else {
                    setFinalReviewConfig(null);
                }
            });
            return unsub;
        }

        if (service.id === '9') {
            const unsub = subscribeToGraduationProjectConfig((config) => {
                if (config) {
                    setGraduationProjectConfig(config);
                } else {
                    setGraduationProjectConfig(null);
                }
            });
            return unsub;
        }

        if (service.id === '12') {
            const unsub = subscribeToStatementEnrollmentConfig((config) => {
                if (config) {
                    setStatementEnrollmentConfig(config);
                }
            });
            return unsub;
        }
    }, [service?.id]);

    // ملء البيانات الشخصية تلقائياً من بيانات المستخدم للخدمة الأول و VIP و دفع المصروفات
    useEffect(() => {
        if (!service || !student) return;

        if (service.id === '1' || service.id === '2' || service.id === '3' || service.id === '4' || service.id === '5' || service.id === '6' || service.id === '7' || service.id === '8' || service.id === '9' || service.id === '10' || service.id === '11' || service.id === '12') {
            const initialData: Record<string, any> = {};
            const addressString = student.address && typeof student.address === 'object'
                ? `${student.address.governorate || ''}, ${student.address.city || ''}, ${student.address.street || ''}, ${student.address.building || ''}, ${student.address.siteNumber || ''}${student.address.landmark ? `, ${student.address.landmark}` : ''}`.replace(/^,\s*|,\s*$/g, '').replace(/,\s*,/g, ',')
                : typeof student.address === 'string' ? student.address : '';

            service.fields.forEach(field => {
                if (field.type === 'editable') {
                    switch (field.name) {
                        case 'full_name':
                        case 'full_name_arabic':
                            initialData[field.name] = student.fullNameArabic || '';
                            break;
                        case 'full_name_english':
                            initialData[field.name] = student.vehicleNameEnglish || '';
                            break;
                        case 'national_id':
                            initialData[field.name] = student.nationalID || '';
                            break;
                        case 'address':
                        case 'address_details':
                            initialData[field.name] = addressString;
                            break;
                        case 'email':
                            initialData[field.name] = student.email || '';
                            break;
                        case 'whatsapp_number':
                        case 'phone_whatsapp':
                        case 'leader_whatsapp':
                            initialData[field.name] = student.whatsappNumber || '';
                            break;
                    }
                } else if (field.type === 'select') {
                    if (service.id === '2' || service.id === '3' || service.id === '4' || service.id === '5' || service.id === '8' || service.id === '9' || service.id === '10' || service.id === '11') {
                        // Set default values for service 4, 5, 8, 9, and 10 fields
                        switch (field.name) {
                            case 'diploma_type':
                                if (student.diplomaType && student.diplomaType.trim() !== '') {
                                    initialData[field.name] = student.diplomaType;
                                } else {
                                    initialData[field.name] = 'اختر نوع الدبلومة';
                                }
                                break;
                            case 'diploma_year':
                                if (service.id === '10') {
                                    initialData[field.name] = 'اختر سنة الدبلومة';
                                } else if (student.diplomaYear && student.diplomaYear.trim() !== '') {
                                    initialData[field.name] = student.diplomaYear;
                                } else {
                                    initialData[field.name] = 'اختر السنه';
                                }
                                break;
                            case 'educational_specialization':
                                if (student.course && student.course.trim() !== '') {
                                    const cleanCourse = student.course.trim();
                                    const mappedCourse = cleanCourse === 'عربي' ? 'لغة عربية'
                                        : cleanCourse === 'إنجليزي' ? 'لغة إنجليزية'
                                        : cleanCourse === 'دراسات' ? 'دراسات اجتماعية'
                                        : cleanCourse;
                                    const existsInOptions = field.options?.includes(mappedCourse);
                                    if (existsInOptions) {
                                        initialData[field.name] = mappedCourse;
                                    } else {
                                        initialData[field.name] = 'أخرى';
                                        initialData[field.name + '_other'] = cleanCourse;
                                    }
                                } else {
                                    initialData[field.name] = 'اختر التخصص';
                                }
                                break;
                            case 'track_category':
                            case 'track':
                                if (student.track && student.track.trim() !== '') {
                                    initialData[field.name] = student.track;
                                } else {
                                    initialData[field.name] = 'اختر المسار';
                                }
                                break;
                        }
                    } else if (service.id === '1') {
                        // Pre-fill Service 1 select fields from profile
                        switch (field.name) {
                            case 'college':
                                if (student.college) initialData[field.name] = student.college;
                                break;
                            case 'department':
                                if (student.department) initialData[field.name] = student.department;
                                break;
                            case 'grade':
                                if (student.grade) initialData[field.name] = student.grade;
                                break;
                        }
                    }
                } else if (field.type === 'text') {
                    // Auto-fill text fields that contain phone/whatsapp
                    if (field.name.includes('phone') || field.name.includes('whatsapp')) {
                        initialData[field.name] = student.whatsappNumber || '';
                    }
                } else if (field.type === 'textarea') {
                    // Auto-fill textarea fields like address_details
                    if (field.name.includes('address')) {
                        initialData[field.name] = addressString;
                    }
                }
            });

            // Special defaults for Service 3 (Book Shipping)
            if (service.id === '3') {
                initialData['number_of_copies'] = 1;
                initialData['names_array'] = [''];
                initialData['tracks_array'] = [''];
                initialData['phone_whatsapp'] = student.whatsappNumber || '';
                initialData['diploma_type'] = student.diplomaType || 'اختر نوع الدبلومة';
            }

            // Special initialization for Service 9 (Graduation Project)
            if (service.id === '9') {
                initialData['student_names'] = '';
            }

            setServiceData(initialData);

            // تعيين حالة الحقول: الحقول التي تحتوي على بيانات مسبقة تكون مغلقة وتحتاج الضغط على القلم، والحقول الفارغة تكون مفتوحة للكتابة مباشرة
            const editableState: Record<string, boolean> = {};
            service.fields.forEach(field => {
                if (field.type === 'editable') {
                    const existingVal = initialData[field.name];
                    const hasVal = existingVal !== undefined && existingVal !== null && String(existingVal).trim() !== '';
                    editableState[field.name] = !hasVal;
                }
                // Also set track fields as non-editable initially if student already has a track
                if ((field.name === 'track' || field.name === 'track_category') && service.id !== '1') {
                    editableState[field.name] = !student.track;
                }
            });
            // For Service 1, also set student_track as non-editable if student has track
            if (service.id === '1' && student.track) {
                editableState['student_track'] = false;
            }
            setEditableFields(editableState);
        }
    }, [service, student]);

    if (!service || !student) {
        return null;
    }

    const toggleFieldEdit = (fieldName: string) => {
        setEditableFields(prev => ({
            ...prev,
            [fieldName]: !prev[fieldName]
        }));
    };


    const handleServiceDataChange = (fieldName: string, value: any) => {
        setServiceData(prev => ({
            ...prev,
            [fieldName]: value
        }));
        if (missingFieldNames.includes(fieldName)) {
            setMissingFieldNames(prev => prev.filter(name => name !== fieldName));
        }
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setIsSubmitting(true);
        setSubmitMessage(null);
        setFormAttempted(true);

        const missingFieldsObjects = service.fields
            .filter(field => {
                if (!field.required) return false;

                // إعادة الموديول لا تحتاج نوع التحول الرقمي (سعرها بالمادة)
                if (isDtRetake && field.name === 'transformation_type') return false;

                // خدمة شحن الكتب: لا نعتمد على student_names في التحقق العام (يتم التحقق باستخدام names_array أدناه)
                if (service.id === '3' && field.name === 'student_names') {
                    return false;
                }

                // حقول القوائم الديناميكية (مثلاً أسماء الطلاب في مشروع التخرج)
                if (field.type === 'dynamic_list') {
                    const rawVal = serviceData[field.name];
                    const baseList: string[] = typeof rawVal === 'string'
                        ? rawVal.split('\n').filter((s: string) => s.trim() !== '')
                        : Array.isArray(rawVal) ? rawVal.filter((s: string) => s.trim() !== '') : [];

                    const pendingInputEl = document.getElementById(`new-item-${field.name}`) as HTMLInputElement | null;
                    const pendingVal = pendingInputEl?.value?.trim() || '';
                    const totalCount = baseList.length + (pendingVal ? 1 : 0);

                    return totalCount === 0;
                }

                const value = serviceData[field.name];
                return !value || (typeof value === 'string' && (value.trim() === '' || value.includes('اختر')));
            });

        const missingFields = missingFieldsObjects.map(field => field.label);
        const newMissingNames = missingFieldsObjects.map(field => field.name);

        const isElectronicPayment = selectedPaymentMethod && selectedPaymentMethod !== 'Cash';
        const requiresReceipt = (service.id === '2' || service.id === '3' || service.id === '4' || service.id === '5' || service.id === '6' || service.id === '7' || service.id === '8' || service.id === '9' || service.id === '10' || service.id === '11' || service.id === '12');

        if (service.paymentMethods.length > 0 && !selectedPaymentMethod) {
            newMissingNames.push('paymentMethod');
        }

        if ((isElectronicPayment || (requiresReceipt && !disabledFields.includes('receipt_upload'))) && !transferPhoneNumber?.trim()) {
            newMissingNames.push('transferPhoneNumber');
        }

        if ((service.id === '2' || service.id === '3' || service.id === '4' || service.id === '5' || service.id === '6' || service.id === '7' || service.id === '8' || service.id === '9' || service.id === '10' || service.id === '11') && !disabledFields.includes('receipt_upload') && receiptFiles.length === 0) {
            newMissingNames.push('receipt_upload');
        }

        if (service.id === '12' && !disabledFields.includes('receipt_upload')) {
            if (receiptFiles.length === 0) newMissingNames.push('receipt_upload');
            if (idCardFiles.length === 0) newMissingNames.push('id_card_upload');
        }

        if (service.id === '6' && !selectedCertificate) {
            newMissingNames.push('certificate');
        }

        if (isDtRetake) {
            if (!normalizeRetakeModules(serviceData.retake_modules).length) newMissingNames.push('retake_modules');
            if (!serviceData.retake_language) newMissingNames.push('retake_language');
        }

        if (service.id === '7' && serviceData.has_cuit_account) {
            const problems = ownAccountProblems(serviceData.cuit_account_email, serviceData.cuit_account_code);
            if (problems.email) newMissingNames.push('cuit_account_email');
            if (problems.code) newMissingNames.push('cuit_account_code');
        }

        // خدمة 5: حل وتسليم التكليفات - يجب اختيار تكليف واحد على الأقل
        if (service.id === '5' && selectedAssignments.length === 0) {
            newMissingNames.push('assignments');
        }

        // التحقق من خيار أخرى للتخصص التربوي
        if (serviceData['educational_specialization'] === 'أخرى' || serviceData['educational_specialization'] === 'Other') {
            const otherSpec = (serviceData['educational_specialization_other'] || '').trim();
            if (!otherSpec) {
                newMissingNames.push('educational_specialization_other');
            }
        }

        setMissingFieldNames(newMissingNames);

        // التحقق من الأسماء والمسارات لخدمة الكتب
        if (service.id === '3' && serviceData.number_of_copies) {
            const copiesCount = parseInt(serviceData.number_of_copies) || 0;
            if (copiesCount < 1 || copiesCount > 10) {
                setSubmitMessage({
                    type: 'error',
                    text: 'عدد النسخ يجب أن يكون بين 1 و 10'
                });
                setIsSubmitting(false);
                return;
            }

            const namesArray = serviceData.names_array || [];
            const tracksArray = serviceData.tracks_array || [];

            if (namesArray.length !== copiesCount || namesArray.some((name: string) => !name || !name.trim())) {
                setSubmitMessage({
                    type: 'error',
                    text: `يرجى ملء جميع الأسماء الرباعية (${copiesCount} أسماء مطلوبة)`
                });
                setIsSubmitting(false);
                return;
            }

            if (tracksArray.length !== copiesCount || tracksArray.some((track: string) => !track || !track.trim())) {
                setSubmitMessage({
                    type: 'error',
                    text: `يرجى ملء جميع المسارات والتخصصات (${copiesCount} مسارات مطلوبة)`
                });
                setIsSubmitting(false);
                return;
            }
        }

        if (missingFields.length > 0) {
            setSubmitMessage({
                type: 'error',
                text: `يرجى ملء الحقول المطلوبة: ${missingFields.join(', ')}`
            });
            setIsSubmitting(false);
            return;
        }

        if (serviceData['educational_specialization'] === 'أخرى' || serviceData['educational_specialization'] === 'Other') {
            const otherSpec = (serviceData['educational_specialization_other'] || '').trim();
            if (!otherSpec) {
                setSubmitMessage({
                    type: 'error',
                    text: 'يرجى كتابة تخصصك التربوي في خانة "اذكر التخصص"'
                });
                setIsSubmitting(false);
                return;
            }
        }

        if (service.paymentMethods.length > 0 && !selectedPaymentMethod) {
            setSubmitMessage({
                type: 'error',
                text: 'يرجى اختيار طريقة دفع'
            });
            setIsSubmitting(false);
            return;
        }

        // التحقق الإجباري من الرقم المحول منه
        if ((isElectronicPayment || (requiresReceipt && !disabledFields.includes('receipt_upload'))) && !transferPhoneNumber?.trim()) {
            setSubmitMessage({
                type: 'error',
                text: 'يرجى إدخال الرقم الذي قمت بالتحويل منه (إجباري لمطابقة الحوالة مع الإدارة)'
            });
            setIsSubmitting(false);
            return;
        }

        // للخدمة VIP وخدمة الكتب وخدمة التكليفات والشهادات ومشروع التخرج واستخراج المستندات، يجب رفع اسكرين تحويل المبلغ
        if ((service.id === '2' || service.id === '3' || service.id === '4' || service.id === '5' || service.id === '6' || service.id === '7' || service.id === '8' || service.id === '9' || service.id === '10' || service.id === '11') && !disabledFields.includes('receipt_upload') && receiptFiles.length === 0) {
            setSubmitMessage({
                type: 'error',
                text: 'يرجى تحميل اسكرين تحويل المبلغ أولاً'
            });
            setIsSubmitting(false);
            return;
        }

        if (service.id === '12') {
            if (receiptFiles.length === 0 || idCardFiles.length === 0) {
                setSubmitMessage({
                    type: 'error',
                    text: 'يرجى رفع المستندات المطلوبة (Screenshot التحويل وصورة البطاقة) أولاً'
                });
                setIsSubmitting(false);
                return;
            }
        }

        // للخدمة 5، يجب اختيار تكليف واحد على الأقل
        if (service.id === '5' && selectedAssignments.length === 0) {
            setSubmitMessage({
                type: 'error',
                text: 'يرجى تحديد التكليفات المطلوبة أولاً (يجب اختيار تكليف واحد على الأقل)'
            });
            setIsSubmitting(false);
            const el = document.getElementById('assignments-selection-section');
            if (el) {
                el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
            return;
        }

        // للخدمة 6، يجب اختيار شهادة
        if (service.id === '6' && !selectedCertificate) {
            setSubmitMessage({
                type: 'error',
                text: 'يرجى اختيار شهادة'
            });
            setIsSubmitting(false);
            return;
        }

        if (service.id === '7' && !isDtRetake && !serviceData.transformation_type) {
            setSubmitMessage({
                type: 'error',
                text: 'يرجى اختيار نوع التحول الرقمي'
            });
            setIsSubmitting(false);
            return;
        }

        if (service.id === '7' && digitalTransformationConfig && (!serviceData.exam_language || serviceData.exam_language === '')) {
            setSubmitMessage({
                type: 'error',
                text: 'يرجى اختيار نوع التدريب'
            });
            setIsSubmitting(false);
            return;
        }

        if (isDtRetake) {
            const problems = retakeProblems({ modules: serviceData.retake_modules, language: serviceData.retake_language || '' });
            if (problems.length) {
                setSubmitMessage({ type: 'error', text: problems.join('، ') });
                setIsSubmitting(false);
                return;
            }
        }

        if (service.id === '7' && serviceData.has_cuit_account) {
            const problems = Object.values(ownAccountProblems(serviceData.cuit_account_email, serviceData.cuit_account_code));
            if (problems.length) {
                setSubmitMessage({ type: 'error', text: problems.join('، ') });
                setIsSubmitting(false);
                return;
            }
        }

        try {
            // Show upload progress for all services
            setUploadProgress({ uploading: true, progress: 0 });

            // Fix TypeScript inferred type by typing requestData as Record<string, any>
            const requestData: Record<string, any> = {
                ...serviceData,
                ...(transferPhoneNumber ? { transfer_phone_number: transferPhoneNumber.trim() } : {})
            };

            // معالجة اختيار أخرى للتخصص التربوي ليكون التخصص المرسل هو الاسم الحقيقي
            if (serviceData['educational_specialization'] === 'أخرى' || serviceData['educational_specialization'] === 'Other') {
                const customSpec = (serviceData['educational_specialization_other'] || '').trim();
                if (customSpec) {
                    requestData['educational_specialization'] = customSpec;
                }
            }

            // Dynamic lists (مثل أسماء الطلاب في مشروع التخرج): أضف أي قيمة مكتوبة في خانة الإضافة حتى لو لم يتم الضغط على زر +
            service.fields
                .filter(field => field.type === 'dynamic_list')
                .forEach(field => {
                    const inputEl = document.getElementById(`new-item-${field.name}`) as HTMLInputElement | null;
                    const pendingVal = inputEl?.value?.trim();
                    if (pendingVal) {
                        const rawVal = requestData[field.name];
                        const list: string[] = typeof rawVal === 'string'
                            ? rawVal.split('\n').filter((s: string) => s.trim() !== '')
                            : Array.isArray(rawVal) ? rawVal.filter((s: string) => s.trim() !== '') : [];
                        list.push(pendingVal);
                        requestData[field.name] = list.join('\n');
                    }
                });

            // Malazem only for service 7 (Digital Transformation)
            if (service.id === '7' && wantsMalazem) {
                requestData.wantsMalazem = true;
            }

            if (service.id === '5') {
                requestData.selectedAssignments = selectedAssignments;
                const selectedAssignmentsData = assignmentsConfig?.assignments.filter(a => selectedAssignments.includes(a.id)) || [];
                requestData.selectedAssignmentsData = selectedAssignmentsData;
                requestData.totalPrice = selectedAssignmentsData.reduce((sum, a) => sum + a.price, 0);
            }
            if (service.id === '6' && selectedCertificate) {
                requestData.selectedCertificate = selectedCertificate;
                requestData.totalPrice = selectedCertificate.price;
            }

            if (service.id === '7') {
                if (serviceData.exam_language) {
                    requestData.selectedExamLanguage = serviceData.exam_language;
                }
                if (isDtRetake) {
                    delete requestData.transformation_type;
                    requestData.retake_modules = normalizeRetakeModules(serviceData.retake_modules);
                    requestData.retake_module_price = retakeModulePrice(digitalTransformationConfig);
                    requestData.totalPrice = dtTotal;
                } else {
                    delete requestData.retake_modules;
                    delete requestData.retake_language;
                    if (dtSelectedType) {
                        requestData.selectedTransformationType = dtSelectedType;
                        requestData.totalPrice = dtTotal;
                    }
                }
                const account = serviceData.has_cuit_account ? ownCuitAccount(serviceData) : null;
                delete requestData.has_cuit_account;
                OWN_ACCOUNT_KEYS.forEach(key => delete requestData[key]);
                if (account) {
                    requestData.cuit_account_email = account.cuitEmail;
                    requestData.cuit_account_code = account.cuitAccessCode;
                }
            }

            if (service.id === '8' && finalReviewConfig) {
                requestData.totalPrice = finalReviewConfig.paymentAmount;
            }

            if (service.id === '2') {
                requestData.totalPrice = 500;
            }
            if (service.id === '3' && bookConfig && serviceData.number_of_copies) {
                requestData.totalPrice = bookConfig.prices[serviceData.number_of_copies] || 0;
            }
            if (service.id === '4' && feesConfig && serviceData.diploma_year) {
                requestData.totalPrice = feesConfig.prices[serviceData.diploma_year] || 0;
            }
            if (service.id === '10') {
                requestData.totalPrice = 700;
            }
            if (service.id === '11') {
                requestData.totalPrice = 300;
            }
            if (service.id === '12') {
                requestData.totalPrice = statementEnrollmentConfig?.paymentAmount || STATEMENT_ENROLLMENT_PRICE;
            }

            const request: ServiceRequest = {
                studentId: student.id || '',
                serviceId: service.id,
                data: requestData,
                documents: (service.id === '2' || service.id === '3' || service.id === '4' || service.id === '5' || service.id === '6' || service.id === '7' || service.id === '8' || service.id === '9' || service.id === '10' || service.id === '11' || service.id === '12') ? receiptFiles : [],
                paymentMethod: selectedPaymentMethod,
                status: 'pending',
                createdAt: new Date().toISOString()
            };

            // Simulate progress for better UX
            setUploadProgress({ uploading: true, progress: 30 });
            await new Promise(resolve => setTimeout(resolve, 75));
            setUploadProgress({ uploading: true, progress: 60 });

            await addServiceRequest(request);

            setUploadProgress({ uploading: true, progress: 100 });
            await new Promise(resolve => setTimeout(resolve, 75));

            // Save & update personal data into existing student document across all services
            if (student?.id) {
                const personalUpdates: Partial<StudentData> = {};

                const fullName = serviceData['full_name'] || serviceData['full_name_arabic'];
                if (fullName && typeof fullName === 'string' && fullName.trim()) {
                    personalUpdates.fullNameArabic = fullName.trim();
                }

                const engName = serviceData['full_name_english'];
                if (engName && typeof engName === 'string' && engName.trim()) {
                    personalUpdates.vehicleNameEnglish = engName.trim();
                }

                const natId = serviceData['national_id'];
                if (natId && typeof natId === 'string' && natId.trim()) {
                    personalUpdates.nationalID = natId.trim();
                }

                const waNum = serviceData['whatsapp_number'] || serviceData['phone_whatsapp'] || serviceData['leader_whatsapp'];
                if (waNum && typeof waNum === 'string' && waNum.trim()) {
                    personalUpdates.whatsappNumber = waNum.trim();
                }

                const emailVal = serviceData['email'];
                if (emailVal && typeof emailVal === 'string' && emailVal.trim()) {
                    personalUpdates.email = emailVal.trim();
                }

                const addrVal = serviceData['address'] || serviceData['address_details'];
                if (addrVal && typeof addrVal === 'string' && addrVal.trim()) {
                    if (typeof student.address === 'object' && student.address !== null) {
                        personalUpdates.address = {
                            ...student.address,
                            street: addrVal.trim()
                        };
                    } else {
                        personalUpdates.address = addrVal.trim();
                    }
                }

                const dipType = serviceData['diploma_type'];
                if (dipType && typeof dipType === 'string' && dipType.trim() && !dipType.includes('اختر')) {
                    personalUpdates.diplomaType = dipType.trim();
                }

                const dipYear = serviceData['diploma_year'];
                if (dipYear && typeof dipYear === 'string' && dipYear.trim() && !dipYear.includes('اختر')) {
                    personalUpdates.diplomaYear = dipYear.trim();
                }

                const spec = (serviceData['educational_specialization'] === 'أخرى' || serviceData['educational_specialization'] === 'Other')
                    ? (serviceData['educational_specialization_other'] || '').trim()
                    : (serviceData['educational_specialization'] || serviceData['course'] || '').trim();
                if (spec && !spec.includes('اختر')) {
                    personalUpdates.course = spec;
                }

                const trk = serviceData['track'] || serviceData['track_category'];
                if (trk && typeof trk === 'string' && trk.trim() && !trk.includes('اختر')) {
                    personalUpdates.track = trk.trim();
                }

                const clg = serviceData['college'];
                if (clg && typeof clg === 'string' && clg.trim() && !clg.includes('اختر')) {
                    personalUpdates.college = clg.trim();
                }

                const dpt = serviceData['department'];
                if (dpt && typeof dpt === 'string' && dpt.trim() && !dpt.includes('اختر')) {
                    personalUpdates.department = dpt.trim();
                }

                const grd = serviceData['grade'];
                if (grd && typeof grd === 'string' && grd.trim() && !grd.includes('اختر')) {
                    personalUpdates.grade = grd.trim();
                }

                // If service 1, calculate track
                if (service.id === '1') {
                    const finalCollege = personalUpdates.college || student.college;
                    const finalDept = personalUpdates.department || student.department;
                    const finalGrade = personalUpdates.grade || student.grade;
                    const calculatedTrack = calculateTrack(finalCollege, finalDept, finalGrade);
                    if (calculatedTrack && !personalUpdates.track) {
                        personalUpdates.track = calculatedTrack;
                    }
                }

                // Ensure routeRegistrationCompleted is true so user is never blocked
                personalUpdates.routeRegistrationCompleted = true;

                if (Object.keys(personalUpdates).length > 0) {
                    await updateStudentData(student.id, personalUpdates);
                    setStudent({ ...student, ...personalUpdates });
                }
            }

            // Show success modal — user must click OK to go back to dashboard
            setSubmitMessage({
                type: 'success',
                text: 'تم تقديم الطلب بنجاح!'
            });
        } catch (error: any) {
            let errorText = error.message || 'حدث خطأ أثناء تقديم الطلب';
            if (
                errorText.toLowerCase().includes('failed to fetch') ||
                errorText.toLowerCase().includes('networkerror') ||
                errorText.toLowerCase().includes('network error') ||
                errorText.toLowerCase().includes('abort')
            ) {
                errorText = 'تعذر الاتصال بالخادم مؤقتاً بسبب ضعف شبكة الإنترنت. يرجى التأكد من اتصالك وإعادة الضغط على تقديم الطلب.';
            }
            setSubmitMessage({
                type: 'error',
                text: errorText
            });
            setUploadProgress({ uploading: false, progress: 0 });
        } finally {
            setIsSubmitting(false);
            setUploadProgress({ uploading: false, progress: 0 });
        }
    };

    const handleSuccessRedirect = () => {
        const studentName =
            (student?.fullNameArabic || '').trim() ||
            (serviceData['full_name'] || '').trim() ||
            (student?.fullNameEnglish || '').trim() ||
            (student?.vehicleNameEnglish || '').trim() ||
            'طالب';

        const studentPhone =
            (student?.whatsappNumber || '').trim() ||
            (serviceData['whatsapp_number'] || '').trim() ||
            (serviceData['phone'] || '').trim() ||
            '';

        const transferPhone =
            (transferPhoneNumber || '').trim() ||
            (serviceData['transfer_phone_number'] || '').trim();

        const serviceTitle =
            (service && service.id === '3' && bookConfig?.serviceName ? bookConfig.serviceName : null) ||
            (service && service.id === '5' && assignmentsConfig?.serviceName ? assignmentsConfig.serviceName : null) ||
            (service && service.id === '8' && finalReviewConfig?.serviceName ? finalReviewConfig.serviceName : null) ||
            (service && service.id === '9' && graduationProjectConfig?.serviceName ? graduationProjectConfig.serviceName : null) ||
            service?.nameAr ||
            'خدمة';

        const transferLine = transferPhone ? `* الرقم المحول منه : ${transferPhone}\n` : '';

        const message = `💥 طلب خدمه 👇
* رقم الموبيل : ${studentPhone}
* الاسم : ${studentName}
${transferLine}تم التقديم علي خدمه ( ${serviceTitle} )
الطلب قيد الانتظار وفي انتظار الموافقة عليه
اتش بي ... ثقه-امان-سرعة🥰`;

        // نستخدم api.whatsapp.com مباشرة بدلاً من wa.me لأن إعادة توجيه wa.me تقوم بتشويه الإيموجي وتحويله إلى ؟
        const whatsappUrl = `https://api.whatsapp.com/send?phone=${POST_SUBMIT_WHATSAPP_MSISDN}&text=${encodeURIComponent(message)}`;

        // التوجيه فوراً إلى الصفحة الرئيسية (لوحة التحكم) لكي يجد الطالب نفسه في الرئيسية عند العودة من واتساب
        onSubmitSuccess();

        // فتح تطبيق أو موقع واتساب
        try {
            const win = window.open(whatsappUrl, '_blank', 'noopener,noreferrer');
            if (!win) {
                window.location.href = whatsappUrl;
            }
        } catch (e) {
            window.location.href = whatsappUrl;
        }
    };

    if (!service || !isActive) {
        return (
            <div className="service-details-page">
                <div className="details-header">
                    <button onClick={onBack} className="back-button">
                        <ArrowRight size={20} />
                        رجوع
                    </button>
                    <h1>{!service ? 'الخدمة غير موجودة' : 'الخدمة غير متوفرة حالياً'}</h1>
                </div>
                {!service ? null : (
                    <div style={{ textAlign: 'center', padding: '100px 20px', color: '#64748b' }}>
                        <AlertCircle size={48} style={{ marginBottom: '20px', opacity: 0.5 }} />
                        <p>عذراً، هذه الخدمة غير متوفرة في الوقت الحالي. يرجى مراجعة الإدارة أو المحاولة لاحقاً.</p>
                    </div>
                )}
            </div>
        );
    }

    return (
        <div className={`service-details-page ${service.id === '7' ? 'digital-transformation-page' : ''}`}>
            <div className="details-header">
                <button onClick={onBack} className="back-button">
                    <ArrowRight size={20} />
                    رجوع
                </button>
                <h1>
                    {service.id === '3' && bookConfig
                        ? bookConfig.serviceName
                        : service.id === '5' && assignmentsConfig
                            ? assignmentsConfig.serviceName
                            : service.id === '8' && finalReviewConfig
                                ? finalReviewConfig.serviceName
                                : service.id === '9' && graduationProjectConfig
                                    ? graduationProjectConfig.serviceName
                                    : service.nameAr}
                </h1>
            </div>

            <form onSubmit={handleSubmit} className="details-form" noValidate>
                <div className="details-container">
                    {service.id === '5' && assignmentsConfig && (
                        <section
                            id="assignments-selection-section"
                            className={`form-section section-assignments ${(formAttempted && missingFieldNames.includes('assignments')) ? 'error-border' : ''}`}
                            style={(formAttempted && missingFieldNames.includes('assignments')) ? { border: '2px solid #ef4444', borderRadius: '14px', padding: '20px', background: '#fef2f2', boxShadow: '0 0 0 4px rgba(239, 68, 68, 0.15)' } : {}}
                        >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px', flexWrap: 'wrap', gap: '8px' }}>
                                <h2 style={{ margin: 0 }}>
                                    حدد التكليفات المطلوبة <span className="required" style={{ color: '#ef4444' }}>*</span>
                                </h2>
                                {formAttempted && missingFieldNames.includes('assignments') && (
                                    <span style={{ color: '#b91c1c', fontWeight: 'bold', fontSize: '14px', background: '#fee2e2', padding: '6px 14px', borderRadius: '8px', border: '1px solid #fca5a5' }}>
                                        ⚠️ يجب اختيار تكليف واحد على الأقل للمتابعة
                                    </span>
                                )}
                            </div>
                            <div className="assignments-cards-grid">
                                {assignmentsConfig.assignments.map((assignment) => (
                                    <div
                                        key={assignment.id}
                                        className={`assignment-card ${selectedAssignments.includes(assignment.id) ? 'selected' : ''}`}
                                        onClick={() => {
                                            if (selectedAssignments.includes(assignment.id)) {
                                                const updated = selectedAssignments.filter(id => id !== assignment.id);
                                                setSelectedAssignments(updated);
                                                if (updated.length === 0) {
                                                    setMissingFieldNames(prev => [...prev.filter(name => name !== 'assignments'), 'assignments']);
                                                }
                                            } else {
                                                // منع اختيار باقة حل وتسليم مع باقة حل PDF في نفس الوقت (العملي متاح مع أي منهما)
                                                let newSelections = selectedAssignments.filter(id => {
                                                    const existing = assignmentsConfig.assignments.find(item => item.id === id);
                                                    if (!existing) return true;
                                                    return !areAssignmentsMutuallyExclusive(assignment, existing);
                                                });

                                                setSelectedAssignments([...newSelections, assignment.id]);
                                                setMissingFieldNames(prev => prev.filter(name => name !== 'assignments'));
                                            }
                                        }}
                                    >
                                        <div className="assignment-select-circle" style={{
                                            width: '24px',
                                            height: '24px',
                                            borderRadius: '50%',
                                            border: selectedAssignments.includes(assignment.id) ? '2px solid #10b981' : '2px solid #d1d5db',
                                            background: selectedAssignments.includes(assignment.id) ? '#10b981' : 'transparent',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            flexShrink: 0,
                                            transition: 'all 0.2s ease',
                                            marginLeft: '12px'
                                        }}>
                                            {selectedAssignments.includes(assignment.id) && (
                                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                                                    <polyline points="20 6 9 17 4 12"></polyline>
                                                </svg>
                                            )}
                                        </div>
                                        <div className="assignment-card-content">
                                            <h3>{assignment.name}</h3>
                                            <div className="assignment-price">{assignment.price} جنيه</div>
                                        </div>
                                        {selectedAssignments.includes(assignment.id) && (
                                            <div className="assignment-selected-indicator">✓</div>
                                        )}
                                    </div>
                                ))}
                            </div>
                            {selectedAssignments.length > 0 && (
                                <div className="selected-assignments-summary">
                                    <strong>التكليفات المختارة:</strong>
                                    <div className="selected-assignments-list">
                                        {assignmentsConfig.assignments
                                            .filter(a => selectedAssignments.includes(a.id))
                                            .map(a => (
                                                <span key={a.id} className="selected-assignment-item">
                                                    {a.name} ({a.price} جنيه)
                                                </span>
                                            ))}
                                    </div>
                                    <div className="total-price">
                                        <strong>المجموع: {assignmentsConfig.assignments
                                            .filter(a => selectedAssignments.includes(a.id))
                                            .reduce((sum, a) => sum + a.price, 0)} جنيه</strong>
                                    </div>
                                </div>
                            )}
                        </section>
                    )}


                    {(service.id === '9' || service.id === '2') && (service.features || (graduationProjectConfig && graduationProjectConfig.features)) && (
                        <section className={`form-section section-features ${service.id === '2' ? 'premium-features' : ''}`}>
                            <h2>المميزات</h2>
                            <ul className="features-list">
                                {(graduationProjectConfig?.features || service.features || []).map((feature, index) => (
                                    <li key={index} className="feature-item">
                                        <CheckCircle size={18} className="feature-icon" />
                                        <span>{feature}</span>
                                    </li>
                                ))}
                            </ul>
                        </section>
                    )}

                    {/* Required Documents Section for Service 10 */}
                    {service.id === '10' && service.requiredDocuments && (
                        <section className="form-section section-features required-docs">
                            <h2>المستندات المطلوبة</h2>
                            <ul className="features-list">
                                {service.requiredDocuments.map((doc, index) => (
                                    <li key={index} className="feature-item">
                                        <FileText size={16} className="feature-icon" />
                                        <span>{doc}</span>
                                    </li>
                                ))}
                            </ul>
                        </section>
                    )}

                    {/* Book Shipping Prices Section (Moved Up) */}
                    {service.id === '3' && bookConfig && (
                        <section className="form-section section-features">
                            <h2>تفاصيل وأسعار النسخ</h2>
                            <div className="book-prices-list">
                                {Object.entries(bookConfig.prices).sort((a, b) => parseInt(a[0]) - parseInt(b[0])).map(([copies, price]) => (
                                    <div key={copies} className="price-item-row">
                                        <span>نسخة {copies === '1' ? 'واحدة' : copies === '2' ? 'نسختين' : `${copies} نسخ`}:</span>
                                        <strong>{price} جنيه</strong>
                                    </div>
                                ))}
                            </div>
                        </section>
                    )}

                    <section className="form-section section-service-data">
                        <h2>{service.id === '1' ? 'بيانات التسجيل' : 'بيانات الخدمة'}</h2>
                        <div className="service-fields">
                            {service.fields.filter(field => !disabledFields.includes(field.name)).map(field => {
                                // Ignore student_names for Service 3 as it's handled by custom logic below
                                if (service.id === '3' && field.name === 'student_names') return null;
                                // إعادة الموديول سعرها بالمادة، فلا تحتاج نوع التحول الرقمي
                                if (isDtRetake && field.name === 'transformation_type') return null;

                                // تجاهل حقول Other إذا لم يتم اختيار Other أو أخرى
                                if (field.name.endsWith('_other')) {
                                    const parentFieldName = field.name.replace('_other', '');
                                    const parentValue = serviceData[parentFieldName];
                                    if (parentValue !== 'Other' && parentValue !== 'أخرى') {
                                        return null;
                                    }
                                }

                                return (
                                    <div key={field.name} className={`form-group ${(formAttempted && missingFieldNames.includes(field.name)) ? 'error-group' : ''}`}>
                                        <label htmlFor={field.name}>
                                            {field.label}
                                            {field.required && <span className="required">*</span>}
                                        </label>

                                        {field.type === 'editable' && (() => {
                                            const val = serviceData[field.name];
                                            const isFieldOpen = editableFields[field.name];
                                            const hasExistingValue = val !== undefined && val !== null && String(val).trim() !== '';
                                            const showReadOnlyWithPencil = !isFieldOpen && hasExistingValue;

                                            return (
                                                <div className="editable-field-container">
                                                    {showReadOnlyWithPencil ? (
                                                        <div className="editable-field-display">
                                                            <input
                                                                id={field.name}
                                                                type="text"
                                                                value={val || ''}
                                                                readOnly
                                                                className="readonly-input"
                                                            />
                                                            <button
                                                                type="button"
                                                                onClick={() => toggleFieldEdit(field.name)}
                                                                className="edit-field-button"
                                                                title="تعديل البيانات الحالية"
                                                            >
                                                                <Pencil size={16} />
                                                            </button>
                                                        </div>
                                                    ) : (
                                                        <>
                                                            <input
                                                                id={field.name}
                                                                type={field.name === 'email' ? 'email' : (field.name.includes('phone') || field.name.includes('whatsapp') || field.name.includes('national_id') ? 'tel' : 'text')}
                                                                inputMode={(field.name.includes('phone') || field.name.includes('whatsapp') || field.name.includes('national_id')) ? 'numeric' : 'text'}
                                                                maxLength={(field.name.includes('phone') || field.name.includes('whatsapp')) ? 11 : (field.name.includes('national_id') ? 14 : undefined)}
                                                                value={val || ''}
                                                                onChange={(e) => {
                                                                    let v = e.target.value;
                                                                    if (field.name.includes('phone') || field.name.includes('whatsapp') || field.name.includes('national_id')) {
                                                                        v = v.replace(/\D/g, '');
                                                                    } else if (field.name === 'full_name_english') {
                                                                        // السماح بالحروف الإنجليزية والمسافات فقط
                                                                        const cleaned = v.replace(/[^a-zA-Z ]/g, '');
                                                                        if (cleaned !== v) {
                                                                            setEnglishNameWarning(true);
                                                                            setTimeout(() => setEnglishNameWarning(false), 3000);
                                                                        } else {
                                                                            setEnglishNameWarning(false);
                                                                        }
                                                                        v = cleaned;
                                                                    }
                                                                    handleServiceDataChange(field.name, v);
                                                                }}
                                                                placeholder={field.name === 'full_name_english' ? 'English letters only - e.g. Ahmed Mohamed' : (field.name === 'email' ? 'example@gmail.com' : field.label)}
                                                                required={field.required}
                                                                className={`editable-input ${(formAttempted && missingFieldNames.includes(field.name)) ? 'error-border' : ''}`}
                                                                dir={field.name === 'full_name_english' ? 'ltr' : undefined}
                                                            />
                                                            {field.name === 'full_name_english' && englishNameWarning && (
                                                                <div style={{
                                                                    color: '#ef4444',
                                                                    fontSize: '12px',
                                                                    marginTop: '4px',
                                                                    display: 'flex',
                                                                    alignItems: 'center',
                                                                    gap: '4px'
                                                                }}>
                                                                    <span>⚠️</span>
                                                                    <span>يُسمح بالحروف الإنجليزية والمسافات فقط. الرموز والأرقام والحروف العربية غير مسموح بها.</span>
                                                                </div>
                                                            )}
                                                        </>
                                                    )}
                                                </div>
                                            );
                                        })()}

                                        {field.type === 'text' && (
                                            <input
                                                id={field.name}
                                                type={field.name.includes('phone') || field.name.includes('whatsapp') || field.name.includes('mobile') || field.name.includes('id') ? 'tel' : 'text'}
                                                inputMode={field.name.includes('phone') || field.name.includes('whatsapp') || field.name.includes('mobile') || field.name.includes('id') ? 'numeric' : 'text'}
                                                maxLength={field.name.includes('phone') || field.name.includes('whatsapp') ? 11 : (field.name.includes('id') ? 14 : undefined)}
                                                value={serviceData[field.name] || ''}
                                                onChange={(e) => {
                                                    let val = e.target.value;
                                                    if (field.name.includes('phone') || field.name.includes('whatsapp') || field.name.includes('mobile') || field.name.includes('id')) {
                                                        val = val.replace(/\D/g, '');
                                                    }
                                                    handleServiceDataChange(field.name, val);
                                                }}
                                                placeholder={field.label}
                                                required={field.required}
                                                className={(formAttempted && missingFieldNames.includes(field.name)) ? 'error-border' : ''}
                                            />
                                        )}

                                        {field.type === 'number' && (
                                            <input
                                                id={field.name}
                                                type="number"
                                                min="1"
                                                max="10"
                                                value={serviceData[field.name] ?? ''}
                                                onChange={(e) => {
                                                    const inputValue = e.target.value;
                                                    // السماح بمسح الحقل تماماً
                                                    if (inputValue === '') {
                                                        handleServiceDataChange(field.name, '');
                                                        return;
                                                    }

                                                    let value = parseInt(inputValue);
                                                    if (!isNaN(value)) {
                                                        // السماح بالصفر أثناء الكتابة ولكن نقيد الحد الأقصى فقط
                                                        if (value > 10) value = 10;
                                                        if (value < 0) value = 1;

                                                        // Special logic for Service 3 copies to update arrays efficiently
                                                        if (service.id === '3' && field.name === 'number_of_copies') {
                                                            setServiceData(prev => {
                                                                // Clamp value strictly for state update to be safe
                                                                const finalValue = value > 10 ? 10 : (value < 1 ? 1 : value);

                                                                const currentNames = prev.names_array || [];
                                                                const currentTracks = prev.tracks_array || [];

                                                                const newNames = Array.from({ length: finalValue }, (_, i) => currentNames[i] || '');
                                                                const newTracks = Array.from({ length: finalValue }, (_, i) => currentTracks[i] || '');

                                                                return {
                                                                    ...prev,
                                                                    [field.name]: finalValue,
                                                                    names_array: newNames,
                                                                    tracks_array: newTracks,
                                                                    names: newNames.join('\n'),
                                                                    tracks: newTracks.join('\n')
                                                                };
                                                            });
                                                        } else {
                                                            // Normal update for other number fields
                                                            handleServiceDataChange(field.name, value);
                                                        }
                                                    }
                                                }}
                                                onWheel={(e) => e.currentTarget.blur()}
                                                placeholder={field.label}
                                                required={field.required}
                                                className={(formAttempted && missingFieldNames.includes(field.name)) ? 'error-border' : ''}
                                            />
                                        )}

                                        {field.type === 'select' && (
                                            <>
                                                {(field.name === 'track' || field.name === 'track_category') && service.id !== '1' && student.track ? (
                                                    // Special rendering for Track field in other services: Show Read-only with Edit Button
                                                    !editableFields[field.name] ? (
                                                        <div className="editable-field-container">
                                                            <div className="editable-field-display">
                                                                <div className="calculated-track-display-mini">
                                                                    {normalizeTrackName(student.track)}
                                                                </div>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => toggleFieldEdit(field.name)}
                                                                    className="edit-field-button"
                                                                    title="تعديل المسار"
                                                                >
                                                                    <Pencil size={16} />
                                                                </button>
                                                            </div>
                                                            <p className="field-note-mini">هذا هو مسارك الافتراضي: <strong>{student.track}</strong>. يمكنك تعديله للأقل.</p>
                                                        </div>
                                                    ) : (
                                                        // Enum dropdown (already existing logic below will handle options, but we wrap in container to show cancel?)
                                                        // Actually we just let it fall through to the select render, but we need to ensure it renders correctly.
                                                        // We'll duplicate the select render here for specific control or just use a flag?
                                                        // Let's implement specific render for track when editing.
                                                        <div className="editable-field-container">
                                                            <select
                                                                id={field.name}
                                                                value={serviceData[field.name] || student.track || ''}
                                                                onChange={(e) => {
                                                                    handleServiceDataChange(field.name, e.target.value);
                                                                }}
                                                                required={field.required}
                                                                className={`editable-input ${(formAttempted && missingFieldNames.includes(field.name)) ? 'error-border' : ''}`}
                                                            >
                                                                <option value="">اختر المسار...</option>
                                                                {field.options?.slice(1).filter(option => {
                                                                    // Filter track options if applicable - fallback for Service 1 or no student track
                                                                    if ((field.name === 'track' || field.name === 'track_category') && student?.track) {
                                                                        const allowed = getAvailableTracks(student.track);
                                                                        return allowed.includes(option);
                                                                    }
                                                                    return true;
                                                                }).map(option => (
                                                                    <option key={option} value={option}>{option}</option>
                                                                ))}
                                                            </select>
                                                            <button
                                                                type="button"
                                                                onClick={() => toggleFieldEdit(field.name)}
                                                                className="edit-field-button cancel-edit"
                                                                title="إلغاء التعديل"
                                                            >
                                                                x
                                                            </button>
                                                        </div>
                                                    )
                                                ) : (
                                                    // Normal Select Render
                                                    field.name === 'diploma_year' && service.id === '4' && feesConfig ? (
                                                        <select
                                                            id={field.name}
                                                            value={serviceData[field.name] || ''}
                                                            onChange={(e) => handleServiceDataChange(field.name, e.target.value)}
                                                            required={field.required}
                                                            className={(formAttempted && missingFieldNames.includes(field.name)) ? 'error-border' : ''}
                                                        >
                                                            <option value="">اختر السنه</option>
                                                            {feesConfig ? (
                                                                Object.keys(feesConfig.prices).sort((a, b) => parseInt(b) - parseInt(a)).map(year => (
                                                                    <option key={year} value={year}>
                                                                        {year} - {feesConfig.prices[year]} جنيه
                                                                    </option>
                                                                ))
                                                            ) : (
                                                                <option disabled>جاري تحميل السنوات...</option>
                                                            )}
                                                        </select>
                                                    ) : field.name === 'track_other' && service.id === '4' ? (
                                                        <>
                                                            {serviceData['track_category'] === 'أخرى' && (
                                                                <input
                                                                    type="text"
                                                                    value={serviceData['track_other'] || ''}
                                                                    onChange={(e) => handleServiceDataChange('track_other', e.target.value)}
                                                                    placeholder="اذكر المسار"
                                                                    required={false}
                                                                    className={`other-input ${(formAttempted && missingFieldNames.includes(field.name)) ? 'error-border' : ''}`}
                                                                />
                                                            )}
                                                        </>
                                                    ) : field.name === 'diploma_year' && service.id === '10' ? (
                                                        <select
                                                            id={field.name}
                                                            value={serviceData[field.name] || ''}
                                                            onChange={(e) => handleServiceDataChange(field.name, e.target.value)}
                                                            required={field.required}
                                                            className={(formAttempted && missingFieldNames.includes(field.name)) ? 'error-border' : ''}
                                                        >
                                                            <option value="">اختر سنة الدبلومة</option>
                                                            {Array.from({ length: 60 }, (_, i) => {
                                                                const startYear = 2029 - i;
                                                                const endYear = 2030 - i;
                                                                return (
                                                                    <option key={startYear} value={`${startYear}/${endYear}`}>
                                                                        {startYear}/{endYear}
                                                                    </option>
                                                                );
                                                            })}
                                                        </select>
                                                    ) : field.name === 'transformation_type' && service.id === '7' ? (
                                                        <select
                                                            id={field.name}
                                                            value={serviceData[field.name] || ''}
                                                            onChange={(e) => handleServiceDataChange(field.name, e.target.value)}
                                                            required={field.required}
                                                            className={(formAttempted && missingFieldNames.includes(field.name)) ? 'error-border' : ''}
                                                        >
                                                            <option value="">اختر نوع التحول الرقمي</option>
                                                            {digitalTransformationConfig ? (
                                                                digitalTransformationConfig.transformationTypes.map(type => (
                                                                    <option key={type.id} value={type.id}>
                                                                        {type.name} - {type.price} جنيه
                                                                    </option>
                                                                ))
                                                            ) : (
                                                                <option disabled>جاري تحميل الأنواع...</option>
                                                            )}
                                                        </select>
                                                    ) : (
                                                        <>
                                                            <select
                                                                id={field.name}
                                                                value={serviceData[field.name] || ''}
                                                                onChange={(e) => {
                                                                    handleServiceDataChange(field.name, e.target.value);
                                                                    // إذا تم اختيار Other أو أخرى، لا نفعل شيء. إذا تم اختيار شيء آخر، نحذف قيمة Other
                                                                    if (e.target.value !== 'Other' && e.target.value !== 'أخرى' && field.hasOther) {
                                                                        handleServiceDataChange(field.name + '_other', '');
                                                                    }
                                                                    // إذا تم تغيير track_category، نعيد تعيين track_other
                                                                    if (field.name === 'track_category' && service.id === '4') {
                                                                        if (e.target.value !== 'أخرى') {
                                                                            handleServiceDataChange('track_other', '');
                                                                        }
                                                                    }
                                                                }}
                                                                required={field.required}
                                                                className={(formAttempted && missingFieldNames.includes(field.name)) ? 'error-border' : ''}
                                                            >
                                                                {field.options?.[0]?.includes('اختر') ? (
                                                                    <option value={field.options[0]}>{field.options[0]}</option>
                                                                ) : (
                                                                    <option value="">اختر...</option>
                                                                )}
                                                                {field.options?.slice(field.options[0]?.includes('اختر') ? 1 : 0)
                                                                    .filter(option => {
                                                                        // Fallback filter for situations where read-only mode isn't active (e.g. Service 1 or no track yet)
                                                                        if ((field.name === 'track' || field.name === 'track_category') && student?.track) {
                                                                            const allowed = getAvailableTracks(student.track);
                                                                            return allowed.includes(option);
                                                                        }
                                                                        return true;
                                                                    })
                                                                    .map(option => (
                                                                        <option key={option} value={option}>{option}</option>
                                                                    ))}
                                                            </select>
                                                            {field.hasOther && (serviceData[field.name] === 'Other' || serviceData[field.name] === 'أخرى') && (
                                                                <input
                                                                    type="text"
                                                                    value={serviceData[field.name + '_other'] || ''}
                                                                    onChange={(e) => handleServiceDataChange(field.name + '_other', e.target.value)}
                                                                    placeholder={field.name === 'educational_specialization' ? 'اذكر التخصص' : field.label.replace('الكلية او المعهد', 'اذكر الكلية او المعهد').replace('القسم او الشعبة', 'اذكر القسم او الشعبة')}
                                                                    required={field.required}
                                                                    className={`other-input ${(formAttempted && missingFieldNames.includes(field.name + '_other')) ? 'error-border' : ''}`}
                                                                />
                                                            )}
                                                        </>
                                                    )
                                                )}
                                            </>
                                        )}

                                        {field.type === 'dynamic_list' && (() => {
                                            const rawVal = serviceData[field.name];
                                            const namesList: string[] = typeof rawVal === 'string'
                                                ? rawVal.split('\n').filter((s: string) => s.trim() !== '')
                                                : Array.isArray(rawVal) ? rawVal.filter((s: string) => s.trim() !== '') : [];

                                            return (
                                                <div className="dynamic-list-container">
                                                    <div className="existing-list">
                                                        {namesList.map((item: string, displayIndex: number) => (
                                                            <div key={displayIndex} className="dynamic-list-item">
                                                                <input
                                                                    type="text"
                                                                    value={item}
                                                                    onChange={(e) => {
                                                                        const newVal = e.target.value;
                                                                        setServiceData(prev => {
                                                                            const prevRaw = prev[field.name];
                                                                            const prevList: string[] = typeof prevRaw === 'string'
                                                                                ? prevRaw.split('\n').filter((s: string) => s.trim() !== '')
                                                                                : Array.isArray(prevRaw) ? prevRaw.filter((s: string) => s.trim() !== '') : [];
                                                                            const updated = [...prevList];
                                                                            if (updated[displayIndex] !== undefined) {
                                                                                updated[displayIndex] = newVal;
                                                                            }
                                                                            return { ...prev, [field.name]: updated.join('\n') };
                                                                        });
                                                                    }}
                                                                    className="dynamic-item-input"
                                                                />
                                                                <button
                                                                    type="button"
                                                                    className="delete-item-btn"
                                                                    onClick={() => {
                                                                        setServiceData(prev => {
                                                                            const prevRaw = prev[field.name];
                                                                            const prevList: string[] = typeof prevRaw === 'string'
                                                                                ? prevRaw.split('\n').filter((s: string) => s.trim() !== '')
                                                                                : Array.isArray(prevRaw) ? prevRaw.filter((s: string) => s.trim() !== '') : [];
                                                                            const updated = [...prevList];
                                                                            updated.splice(displayIndex, 1);
                                                                            return { ...prev, [field.name]: updated.join('\n') };
                                                                        });
                                                                    }}
                                                                >
                                                                    <Trash2 size={18} />
                                                                </button>
                                                            </div>
                                                        ))}
                                                    </div>

                                                    <div className="add-new-item-row">
                                                        <input
                                                            type="text"
                                                            placeholder="أضف اسم طالب..."
                                                            id={`new-item-${field.name}`}
                                                            className="new-item-input"
                                                            onKeyDown={(e) => {
                                                                if (e.key === 'Enter') {
                                                                    e.preventDefault();
                                                                    const input = e.currentTarget;
                                                                    const val = input.value.trim();
                                                                    if (val) {
                                                                        setServiceData(prev => {
                                                                            const prevRaw = prev[field.name];
                                                                            let prevList: string[] = typeof prevRaw === 'string'
                                                                                ? prevRaw.split('\n').filter((s: string) => s.trim() !== '')
                                                                                : Array.isArray(prevRaw) ? prevRaw.filter((s: string) => s.trim() !== '') : [];
                                                                            prevList.push(val);
                                                                            return { ...prev, [field.name]: prevList.join('\n') };
                                                                        });
                                                                        if (missingFieldNames.includes(field.name)) {
                                                                            setMissingFieldNames(prev => prev.filter(name => name !== field.name));
                                                                        }
                                                                        input.value = '';
                                                                    }
                                                                }
                                                            }}
                                                        />
                                                        <button
                                                            type="button"
                                                            className="add-item-btn"
                                                            onClick={() => {
                                                                const input = document.getElementById(`new-item-${field.name}`) as HTMLInputElement;
                                                                if (input && input.value.trim()) {
                                                                    const val = input.value.trim();
                                                                    setServiceData(prev => {
                                                                        const prevRaw = prev[field.name];
                                                                        let prevList: string[] = typeof prevRaw === 'string'
                                                                            ? prevRaw.split('\n').filter((s: string) => s.trim() !== '')
                                                                            : Array.isArray(prevRaw) ? prevRaw.filter((s: string) => s.trim() !== '') : [];
                                                                        prevList.push(val);
                                                                        return { ...prev, [field.name]: prevList.join('\n') };
                                                                    });
                                                                    if (missingFieldNames.includes(field.name)) {
                                                                        setMissingFieldNames(prev => prev.filter(name => name !== field.name));
                                                                    }
                                                                    input.value = '';
                                                                }
                                                            }}
                                                        >
                                                            <Plus size={20} />
                                                        </button>
                                                    </div>
                                                </div>
                                            );
                                        })()}

                                        {field.type === 'textarea' && (
                                            <textarea
                                                id={field.name}
                                                value={serviceData[field.name] || ''}
                                                onChange={(e) => handleServiceDataChange(field.name, e.target.value)}
                                                placeholder={field.label}
                                                required={field.required}
                                                rows={4}
                                                className={(formAttempted && missingFieldNames.includes(field.name)) ? 'error-border' : ''}
                                            />
                                        )}
                                    </div>
                                );
                            })}

                            {/* Display Track for Service 1 if student has one */}
                            {service.id === '1' && student.track && (
                                <div className={`form-group ${(formAttempted && missingFieldNames.includes('track')) ? 'error-group' : ''}`} style={{ gridColumn: '1 / -1' }}>
                                    <label htmlFor="student-track">
                                        المسار المحسوب
                                        <span className="required">*</span>
                                    </label>
                                    {!editableFields['student_track'] ? (
                                        <div className="editable-field-container">
                                            <div className="editable-field-display">
                                                <div className="calculated-track-display-mini">
                                                    {normalizeTrackName(student.track)}
                                                </div>
                                                <button
                                                    type="button"
                                                    onClick={() => toggleFieldEdit('student_track')}
                                                    className="edit-field-button"
                                                    title="تعديل المسار"
                                                >
                                                    <Pencil size={16} />
                                                </button>
                                            </div>
                                            <p className="field-note-mini">هذا هو مسارك المحفوظ: <strong>{student.track}</strong>. يمكنك تعديله للأقل.</p>
                                        </div>
                                    ) : (
                                        <div className="editable-field-container">
                                            <select
                                                id="student-track"
                                                value={serviceData['track'] || student.track || ''}
                                                onChange={(e) => handleServiceDataChange('track', e.target.value)}
                                                className={`editable-input ${(formAttempted && missingFieldNames.includes('track')) ? 'error-border' : ''}`}
                                            >
                                                <option value="">اختر المسار...</option>
                                                {getAvailableTracks(student.track).map(track => (
                                                    <option key={track} value={track}>{track}</option>
                                                ))}
                                            </select>
                                            <button
                                                type="button"
                                                onClick={() => toggleFieldEdit('student_track')}
                                                className="edit-field-button cancel-edit"
                                                title="إلغاء التعديل"
                                            >
                                                x
                                            </button>
                                        </div>
                                    )}
                                </div>
                            )}



                            {/* Dynamic Names and Tracks Fields for Books Service - داخل نفس القسم */}
                            {service.id === '3' && serviceData.number_of_copies && serviceData.number_of_copies !== '' && parseInt(serviceData.number_of_copies) > 0 && (
                                <div style={{ gridColumn: '1 / -1', width: '100%', marginTop: '20px' }}>
                                    <div className="dynamic-fields-section">
                                        <h3 className="dynamic-fields-title" style={{ marginBottom: '15px', color: '#4F46E5', borderBottom: '1px solid #eee', paddingBottom: '10px' }}>
                                            تفاصيل النسخ ({serviceData.number_of_copies})
                                        </h3>

                                        <div className="dynamic-fields-container" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
                                            {Array.from({ length: Math.min(parseInt(serviceData.number_of_copies) || 1, 10) }, (_, index) => {
                                                const numberNames = ['الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس', 'السادس', 'السابع', 'الثامن', 'التاسع', 'العاشر'];
                                                const ordName = numberNames[index] || (index + 1);

                                                return (
                                                    <div key={index} className="copy-row-container" style={{
                                                        display: 'flex',
                                                        gap: '15px',
                                                        alignItems: 'flex-start',
                                                        background: '#f8fafc',
                                                        padding: '15px',
                                                        borderRadius: '12px',
                                                        border: '1px solid #e2e8f0'
                                                    }}>
                                                        {/* رقم النسخة */}
                                                        <div style={{
                                                            minWidth: '30px',
                                                            height: '30px',
                                                            background: '#4F46E5',
                                                            color: 'white',
                                                            borderRadius: '50%',
                                                            display: 'flex',
                                                            alignItems: 'center',
                                                            justifyContent: 'center',
                                                            fontWeight: 'bold',
                                                            marginTop: '25px',
                                                            flexShrink: 0
                                                        }}>
                                                            {index + 1}
                                                        </div>

                                                        {/* حقل الاسم */}
                                                        <div className={`form-group ${(formAttempted && missingFieldNames.includes(`name_${index}`)) ? 'error-group' : ''}`} style={{ flex: 1, marginBottom: 0 }}>
                                                            <label htmlFor={`name_${index}`} style={{ fontSize: '14px' }}>
                                                                الاسم {ordName} رباعي
                                                                <span className="required">*</span>
                                                            </label>
                                                            <input
                                                                id={`name_${index}`}
                                                                type="text"
                                                                value={serviceData.names_array?.[index] || ''}
                                                                onChange={(e) => {
                                                                    const namesArray = [...(serviceData.names_array || [])];
                                                                    namesArray[index] = e.target.value;
                                                                    setServiceData(prev => ({
                                                                        ...prev,
                                                                        names_array: namesArray,
                                                                        names: namesArray.join('\n')
                                                                    }));
                                                                    setMissingFieldNames(prev => prev.filter(name => name !== `name_${index}`));
                                                                }}
                                                                placeholder={`اكتب الاسم ${ordName} رباعي`}
                                                                required
                                                                style={{ width: '100%' }}
                                                                className={(formAttempted && missingFieldNames.includes(`name_${index}`)) ? 'error-border' : ''}
                                                            />
                                                        </div>

                                                        {/* حقل المسار */}
                                                        <div className={`form-group ${(formAttempted && missingFieldNames.includes(`track_${index}`)) ? 'error-group' : ''}`} style={{ flex: 1, marginBottom: 0 }}>
                                                            <label htmlFor={`track_${index}`} style={{ fontSize: '14px' }}>
                                                                اكتب المسار و التخصص
                                                                <span className="required">*</span>
                                                            </label>
                                                            <input
                                                                id={`track_${index}`}
                                                                type="text"
                                                                value={serviceData.tracks_array?.[index] || ''}
                                                                onChange={(e) => {
                                                                    const tracksArray = [...(serviceData.tracks_array || [])];
                                                                    tracksArray[index] = e.target.value;
                                                                    setServiceData(prev => ({
                                                                        ...prev,
                                                                        tracks_array: tracksArray,
                                                                        tracks: tracksArray.join('\n')
                                                                    }));
                                                                    setMissingFieldNames(prev => prev.filter(name => name !== `track_${index}`));
                                                                }}
                                                                placeholder="اكتب المسار و التخصص"
                                                                required
                                                                style={{ width: '100%' }}
                                                                className={(formAttempted && missingFieldNames.includes(`track_${index}`)) ? 'error-border' : ''}
                                                            />
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>
                    </section>


                    {service.id === '6' && certificatesConfig && certificatesConfig.certificates && (
                        <section className="certificates-section-modern">
                            <div className={`certificates-container ${(formAttempted && missingFieldNames.includes('certificate')) ? 'error-group' : ''}`}>
                                <div className="certificates-title-section">
                                    <div className="title-icon">
                                        <Award size={32} />
                                    </div>
                                    <div className="title-content">
                                        <h2>اختر شهادتك</h2>
                                        <p>اختر الشهادة المناسبة لاحتياجاتك من الخيارات المتاحة</p>
                                    </div>
                                </div>

                                <div className="certificates-selection-area">
                                    {certificatesConfig.certificates.length > 0 ? (
                                        <div className="certificates-options">
                                            {certificatesConfig.certificates.map((certificate) => (
                                                <div
                                                    key={certificate.id}
                                                    className={`certificate-option ${selectedCertificate?.id === certificate.id ? 'active' : ''}`}
                                                    onClick={() => {
                                                        setSelectedCertificate(certificate);
                                                        setMissingFieldNames(prev => prev.filter(name => name !== 'certificate'));
                                                    }}
                                                >
                                                    <div className="certificate-option-content">
                                                        <div className="certificate-image-wrapper">
                                                            {certificate.imageUrl && certificate.imageUrl.trim() !== '' ? (
                                                                <img
                                                                    src={certificate.imageUrl}
                                                                    alt={certificate.name}
                                                                    className="certificate-option-image"
                                                                    onError={(e) => {
                                                                        e.currentTarget.style.display = 'none';
                                                                        const placeholder = e.currentTarget.parentElement?.querySelector('.image-fallback');
                                                                        if (placeholder) {
                                                                            (placeholder as HTMLElement).style.display = 'flex';
                                                                        }
                                                                    }}
                                                                />
                                                            ) : null}
                                                            <div className="image-fallback" style={{ display: !certificate.imageUrl || certificate.imageUrl.trim() === '' ? 'flex' : 'none' }}>
                                                                <Award size={24} />
                                                            </div>
                                                        </div>

                                                        <div className="certificate-option-details">
                                                            <h3 className="certificate-option-title">{certificate.name}</h3>
                                                            <div className="certificate-option-price">
                                                                <span className="price-value">{certificate.price}</span>
                                                                <span className="price-unit">جنيه</span>
                                                            </div>
                                                            {certificate.fields && certificate.fields.length > 0 && (
                                                                <div className="certificate-option-meta">
                                                                    <FileText size={14} />
                                                                    <span>{certificate.fields.length} حقول مطلوبة</span>
                                                                </div>
                                                            )}
                                                        </div>

                                                        <div className="certificate-selection-indicator">
                                                            {selectedCertificate?.id === certificate.id ? (
                                                                <div className="selected-indicator">
                                                                    <CheckCircle size={20} />
                                                                    <span>مختار</span>
                                                                </div>
                                                            ) : (
                                                                <div className="select-indicator">
                                                                    <span>اختر</span>
                                                                </div>
                                                            )}
                                                        </div>
                                                    </div>

                                                    {certificate.description && (
                                                        <div className="certificate-option-description">
                                                            <p>{certificate.description.split('\n')[0]}</p>
                                                        </div>
                                                    )}
                                                </div>
                                            ))}
                                        </div>
                                    ) : (
                                        <div className="no-certificates-state">
                                            <div className="empty-state-icon">
                                                <Award size={48} />
                                            </div>
                                            <h3>لا توجد شهادات متاحة</h3>
                                            <p>سنضيف شهادات جديدة قريباً</p>
                                        </div>
                                    )}
                                </div>

                                {selectedCertificate && (
                                    <div className="certificate-details-form">
                                        <div className="form-header">
                                            <div className="selected-certificate-summary">
                                                <div className="summary-icon">
                                                    <CheckCircle size={24} />
                                                </div>
                                                <div className="summary-content">
                                                    <h3>{selectedCertificate.name}</h3>
                                                    <p className="summary-price">{selectedCertificate.price} جنيه</p>
                                                </div>
                                            </div>
                                        </div>

                                        <div className="form-content">
                                            {selectedCertificate.description && (
                                                <div className="certificate-description-section">
                                                    <h4>تفاصيل الشهادة</h4>
                                                    <div className="description-text">
                                                        {selectedCertificate.description.split('\n').map((line, index) => (
                                                            <p key={index}>{line}</p>
                                                        ))}
                                                    </div>
                                                </div>
                                            )}

                                            {selectedCertificate.fields && selectedCertificate.fields.length > 0 && (
                                                <div className="certificate-fields-section">
                                                    <h4>المعلومات المطلوبة</h4>
                                                    <div className="fields-container">
                                                        {selectedCertificate.fields.map((field) => (
                                                            <div key={field.name} className={`field-wrapper ${(formAttempted && missingFieldNames.includes(field.name)) ? 'error-group' : ''}`}>
                                                                <label htmlFor={field.name} className="field-label-clean">
                                                                    {field.label}
                                                                    {field.required && <span className="field-required">*</span>}
                                                                </label>
                                                                {field.type === 'text' && (
                                                                    <input
                                                                        id={field.name}
                                                                        type="text"
                                                                        value={serviceData[field.name] || ''}
                                                                        onChange={(e) => handleServiceDataChange(field.name, e.target.value)}
                                                                        placeholder={field.placeholder || field.label}
                                                                        required={field.required}
                                                                        className={`field-input-clean ${(formAttempted && missingFieldNames.includes(field.name)) ? 'error-border' : ''}`}
                                                                    />
                                                                )}
                                                                {field.type === 'date' && (
                                                                    <input
                                                                        id={field.name}
                                                                        type="text"
                                                                        value={serviceData[field.name] || ''}
                                                                        onChange={(e) => handleServiceDataChange(field.name, e.target.value)}
                                                                        placeholder={field.placeholder || 'mm/dd/yyyy'}
                                                                        required={field.required}
                                                                        className={`field-input-clean ${(formAttempted && missingFieldNames.includes(field.name)) ? 'error-border' : ''}`}
                                                                    />
                                                                )}
                                                                {field.type === 'select' && field.options && (
                                                                    <select
                                                                        id={field.name}
                                                                        value={serviceData[field.name] || ''}
                                                                        onChange={(e) => handleServiceDataChange(field.name, e.target.value)}
                                                                        required={field.required}
                                                                        className={`field-select-clean ${(formAttempted && missingFieldNames.includes(field.name)) ? 'error-border' : ''}`}
                                                                    >
                                                                        <option value="">اختر...</option>
                                                                        {field.options.map(option => (
                                                                            <option key={option} value={option}>{option}</option>
                                                                        ))}
                                                                    </select>
                                                                )}
                                                            </div>
                                                        ))}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                )}
                            </div>
                        </section>
                    )}

                    {service.id === '7' && (
                        <section className="form-section">
                            <h2>هل قدّمت قبل كده؟</h2>
                            <OwnAccountFields
                                hasAccount={Boolean(serviceData.has_cuit_account)}
                                email={serviceData.cuit_account_email || ''}
                                code={serviceData.cuit_account_code || ''}
                                showErrors={formAttempted}
                                onHasAccountChange={(hasAccount) => handleServiceDataChange('has_cuit_account', hasAccount)}
                                onEmailChange={(email) => handleServiceDataChange('cuit_account_email', email)}
                                onCodeChange={(code) => handleServiceDataChange('cuit_account_code', code)}
                            />
                        </section>
                    )}

                    {service.id === '7' && (
                        <section className="form-section">
                            <h2>نوع التدريب</h2>
                            <div className="exam-language-section">
                                {(() => {
                                    const availableLanguages = (digitalTransformationConfig?.examLanguage && digitalTransformationConfig.examLanguage.length > 0)
                                        ? digitalTransformationConfig.examLanguage
                                        : ['إختبار فقط', 'إختبار فقط (بالغة الإنجليزية)'];

                                    return (
                                        <div className={`field-wrapper ${(formAttempted && missingFieldNames.includes('exam_language')) ? 'error-group' : ''}`}>
                                            <label htmlFor="exam_language" className="field-label-clean">
                                                اختر نوع التدريب <span className="field-required">*</span>
                                            </label>
                                            <select
                                                id="exam_language"
                                                value={serviceData['exam_language'] || ''}
                                                onChange={(e) => handleServiceDataChange('exam_language', e.target.value)}
                                                required
                                                className={`field-select-clean ${(formAttempted && missingFieldNames.includes('exam_language')) ? 'error-border' : ''}`}
                                            >
                                                <option value="">اختر نوع التدريب...</option>
                                                {[...availableLanguages.filter(language => !isRetakeChoice(language)), RETAKE_CHOICE].map((language, index) => (
                                                    <option key={index} value={language}>{language}</option>
                                                ))}
                                            </select>
                                        </div>
                                    );
                                })()}
                                {isDtRetake && (
                                    <RetakeModulesPicker
                                        modules={normalizeRetakeModules(serviceData.retake_modules)}
                                        language={serviceData.retake_language || ''}
                                        modulePrice={retakeModulePrice(digitalTransformationConfig)}
                                        showErrors={formAttempted}
                                        onModulesChange={(modules) => handleServiceDataChange('retake_modules', modules)}
                                        onLanguageChange={(language) => handleServiceDataChange('retake_language', language)}
                                    />
                                )}
                            </div>
                        </section>
                    )}

                    {!disabledFields.includes('payment_section') && service.paymentMethods && service.paymentMethods.length > 0 && (
                        <section className="form-section section-payment">
                            <h2>خدمات الدفع</h2>

                            {service.id === '7' && (
                                <div style={{ marginBottom: '20px', padding: '15px', background: 'linear-gradient(135deg, #eff6ff, #e0f2fe)', borderRadius: '12px', border: '1px solid #93c5fd', boxShadow: '0 2px 8px rgba(59,130,246,0.1)' }}>
                                    <label style={{ display: 'flex', alignItems: 'center', gap: '12px', cursor: 'pointer', fontSize: '15px', fontWeight: 'bold', color: '#1e3a8a' }}>
                                        <input
                                            type="checkbox"
                                            checked={wantsMalazem}
                                            onChange={(e) => setWantsMalazem(e.target.checked)}
                                            style={{ width: '22px', height: '22px', accentColor: '#2563eb', borderRadius: '4px' }}
                                        />
                                        <div>
                                            <span>إضافة ملازم مع طلب التقديم</span>
                                            <span style={{ display: 'block', fontSize: '13px', color: '#3b82f6', fontWeight: '600', marginTop: '2px' }}>+ 200 جنيه إضافية</span>
                                        </div>
                                    </label>
                                </div>
                            )}

                            {service.id === '3' && bookConfig && (
                                <div className="payment-amount">
                                    {serviceData.number_of_copies && (
                                        <div className="selected-price">
                                            <strong>
                                                المبلغ المستحق للدفع: {bookConfig.prices[serviceData.number_of_copies] || 'يرجى تحديد عدد النسخ'} جنيه
                                            </strong>
                                        </div>
                                    )}
                                </div>
                            )}
                            {service.id === '4' && feesConfig && serviceData.diploma_year && feesConfig.prices[serviceData.diploma_year] && (
                                <div className="payment-amount">
                                    <div className="selected-price">
                                        <strong>
                                            مصروفات السنة الدراسية {serviceData.diploma_year}: {feesConfig.prices[serviceData.diploma_year]} جنيه
                                        </strong>
                                    </div>
                                </div>
                            )}
                            {service.id === '5' && assignmentsConfig && (
                                <div className="payment-amount">
                                    {selectedAssignments.length > 0 ? (
                                        <div className="selected-price">
                                            <strong>
                                                المبلغ المستحق للدفع: {assignmentsConfig.assignments
                                                    .filter(a => selectedAssignments.includes(a.id))
                                                    .reduce((sum, a) => sum + a.price, 0)} جنيه
                                            </strong>
                                        </div>
                                    ) : (
                                        <div className="selected-price" style={{ color: '#d97706', background: '#fffbeb', border: '1px dashed #f59e0b', padding: '12px 16px', borderRadius: '8px', fontSize: '14px', lineHeight: '1.6' }}>
                                            ⚠️ <strong>يرجى اختيار التكليفات المطلوبة أولاً</strong> من الأعلى لعرض المبلغ المستحق للدفع وطرق التحويل.
                                        </div>
                                    )}
                                </div>
                            )}
                            {service.id === '10' && (
                                <div className="payment-amount">
                                    <div className="selected-price">
                                        <strong>
                                            المبلغ المستحق للدفع: 700 جنيه
                                        </strong>
                                    </div>
                                </div>
                            )}
                            {service.id === '11' && (
                                <div className="payment-amount">
                                    <div className="selected-price">
                                        <strong>
                                            المبلغ المستحق للدفع: 300 جنيه
                                        </strong>
                                    </div>
                                </div>
                            )}
                            {service.id === '12' && (
                                <div className="payment-amount">
                                    <div className="selected-price">
                                        <strong>
                                            المبلغ المستحق للدفع: {statementEnrollmentConfig?.paymentAmount || STATEMENT_ENROLLMENT_PRICE} جنيه
                                        </strong>
                                    </div>
                                </div>
                            )}
                            {service.id === '6' && selectedCertificate && (
                                <div className="payment-amount">
                                    <div className="selected-price">
                                        <strong>
                                            المبلغ المستحق للدفع: {selectedCertificate.price} جنيه
                                        </strong>
                                    </div>
                                </div>
                            )}
                            {service.id === '7' && (isDtRetake ? normalizeRetakeModules(serviceData.retake_modules).length > 0 : Boolean(dtSelectedType)) && (
                                <div className="payment-amount">
                                    <div className="selected-price">
                                        <strong>
                                            المبلغ المستحق للدفع: {dtTotal} جنيه
                                            {wantsMalazem && <span style={{ fontSize: '13px', color: '#2563eb', marginRight: '8px' }}>(شامل 200 جنيه ملازم)</span>}
                                        </strong>
                                    </div>
                                </div>
                            )}
                            {service.id === '8' && finalReviewConfig && (
                                <div className="payment-amount">
                                    <div className="selected-price">
                                        <strong>
                                            المبلغ المستحق للدفع: {finalReviewConfig.paymentAmount} جنيه
                                        </strong>
                                    </div>
                                </div>
                            )}
                            {service.id === '9' && graduationProjectConfig && graduationProjectConfig.prices && graduationProjectConfig.prices.length > 0 && (
                                <div className="payment-amount">
                                    <div className="graduation-prices-list">
                                        {graduationProjectConfig.prices.map((priceItem) => (
                                            <div key={priceItem.id} className="selected-price graduation-price-item">
                                                <strong>المبلغ المستحق للدفع: {priceItem.price} جنيه</strong>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}
                            {service.id === '2' && (
                                <div className="payment-amount">
                                    <div className="selected-price">
                                        <strong>
                                            المبلغ المستحق للدفع: 500 جنيه للترم الواحد
                                        </strong>
                                    </div>
                                </div>
                            )}
                            <div className={`payment-methods ${(formAttempted && missingFieldNames.includes('paymentMethod')) ? 'error-border' : ''}`}>
                                {service.paymentMethods && service.paymentMethods.length > 0 && service.paymentMethods.map(method => {
                                    const phoneNumber = getServicePaymentNumber(service.id, method, {
                                        '2': feesConfig?.paymentMethods || bookConfig?.paymentMethods,
                                        '3': bookConfig?.paymentMethods,
                                        '4': feesConfig?.paymentMethods,
                                        '5': assignmentsConfig?.paymentMethods,
                                        '6': certificatesConfig?.paymentMethods,
                                        '7': digitalTransformationConfig?.paymentMethods,
                                        '8': finalReviewConfig?.paymentMethods,
                                        '9': graduationProjectConfig?.paymentMethods,
                                        '10': feesConfig?.paymentMethods || bookConfig?.paymentMethods,
                                        '11': digitalTransformationConfig?.paymentMethods || feesConfig?.paymentMethods,
                                        '12': statementEnrollmentConfig?.paymentMethods
                                    });

                                    const mainTitle = method === 'Vodafone' ? 'فودافون كاش' : method === 'instaPay' ? 'انستا باي' : method;
                                    const displayIdentifier = phoneNumber;
                                    const copyValue = phoneNumber;

                                    return (
                                        <label key={method} className="payment-option" onClick={(e) => {
                                            e.preventDefault();
                                            if (selectedPaymentMethod !== method) {
                                                setSelectedPaymentMethod(method);
                                                setTransferPhoneNumber(''); // Reset on change
                                            }

                                            if (copyValue) {
                                                // Copy phone number to clipboard (not the @instapay identifier)
                                                navigator.clipboard.writeText(copyValue);

                                                // Show stylish toast
                                                setShowCopyToast(true);
                                                setTimeout(() => setShowCopyToast(false), 3000);
                                            }
                                        }}>
                                            <input
                                                type="radio"
                                                name="paymentMethod"
                                                value={method}
                                                checked={selectedPaymentMethod === method}
                                                readOnly
                                                style={{ pointerEvents: 'none' }}
                                            />
                                            <div className="payment-info">
                                                <span className="payment-label">{mainTitle}</span>
                                                {displayIdentifier && <span className="payment-number">{displayIdentifier}</span>}
                                            </div>
                                        </label>
                                    );
                                })}
                            </div>

                            {selectedPaymentMethod && selectedPaymentMethod !== 'Cash' && (
                                <div style={{
                                    marginTop: '20px',
                                    padding: '16px',
                                    background: (formAttempted && missingFieldNames.includes('transferPhoneNumber')) ? '#fff1f2' : '#f8fafc',
                                    borderRadius: '12px',
                                    border: (formAttempted && missingFieldNames.includes('transferPhoneNumber')) ? '2px solid #ef4444' : '1px solid #e2e8f0',
                                    transition: 'all 0.2s ease'
                                }}>
                                    <label style={{ display: 'block', marginBottom: '6px', fontWeight: 'bold', color: (formAttempted && missingFieldNames.includes('transferPhoneNumber')) ? '#991b1b' : '#1e293b', fontSize: '15px' }}>
                                        الرقم الذي قمت بالتحويل منه (سيظهر للإدارة للمطابقة)
                                        <span style={{ color: '#ef4444', marginRight: '6px', fontWeight: 'bold' }}>* (مطلوب إجباري)</span>
                                    </label>
                                    <p style={{ fontSize: '13px', color: '#64748b', marginBottom: '10px' }}>
                                        يرجى كتابة رقم الهاتف أو المحفظة التي قمت بالتحويل منها حتى تتمكن الإدارة من تأكيد طلبك ومطابقته فوراً.
                                    </p>
                                    <input
                                        type="text"
                                        placeholder={`اكتب رقمك المحول منه عبر ${selectedPaymentMethod === 'Vodafone' ? 'فودافون كاش' : selectedPaymentMethod === 'instaPay' ? 'انستا باي' : selectedPaymentMethod} هنا...`}
                                        value={transferPhoneNumber}
                                        onChange={(e) => {
                                            setTransferPhoneNumber(e.target.value);
                                            if (missingFieldNames.includes('transferPhoneNumber')) {
                                                setMissingFieldNames(prev => prev.filter(n => n !== 'transferPhoneNumber'));
                                            }
                                        }}
                                        style={{
                                            width: '100%',
                                            padding: '12px 16px',
                                            border: (formAttempted && missingFieldNames.includes('transferPhoneNumber')) ? '2px solid #ef4444' : '1px solid #cbd5e1',
                                            borderRadius: '8px',
                                            fontSize: '15px',
                                            outline: 'none',
                                            background: '#ffffff',
                                            transition: 'border-color 0.2s'
                                        }}
                                        onFocus={(e) => e.target.style.borderColor = (formAttempted && missingFieldNames.includes('transferPhoneNumber')) ? '#ef4444' : '#3b82f6'}
                                        onBlur={(e) => e.target.style.borderColor = (formAttempted && missingFieldNames.includes('transferPhoneNumber')) ? '#ef4444' : '#cbd5e1'}
                                        required
                                    />
                                    {(formAttempted && missingFieldNames.includes('transferPhoneNumber')) && (
                                        <span style={{ color: '#ef4444', fontSize: '13px', fontWeight: 'bold', display: 'block', marginTop: '6px' }}>
                                            ⚠️ يرجى كتابة الرقم الذي قمت بالتحويل منه أولاً للمطابقة مع الإيصال
                                        </span>
                                    )}
                                </div>
                            )}
                        </section>
                    )}

                    {!disabledFields.includes('receipt_upload') && (service.id === '2' || service.id === '3' || service.id === '4' || service.id === '5' || service.id === '6' || service.id === '7' || service.id === '8' || service.id === '9' || service.id === '10' || service.id === '11') && (
                        <section className={`form-section section-receipt ${(formAttempted && missingFieldNames.includes('receipt_upload')) ? 'error-border' : ''}`}>
                            <h2>{service.id === '10' ? 'رفع الأوراق والمستندات المطلوبة' : 'حمل اسكرين تحويل المبلغ'}</h2>

                            <p className="receipt-note">
                                {service.id === '10'
                                    ? 'يرجى رفع صور المستندات المطلوبة واسكرين تحويل المبلغ (يمكنك اختيار أكثر من ملف)'
                                    : 'يرجى تحميل اسكرين تحويل المبلغ قبل تقديم الطلب'}
                            </p>
                            {service.id === '5' && selectedAssignments.length === 0 ? (
                                <div style={{ textAlign: 'center', padding: '24px 16px', background: '#f8fafc', border: '2px dashed #cbd5e1', borderRadius: '12px' }}>
                                    <div style={{ fontSize: '26px', marginBottom: '8px' }}>📋</div>
                                    <p style={{ fontWeight: 'bold', color: '#1e293b', margin: '0 0 6px 0', fontSize: '15px' }}>
                                        يرجى تحديد التكليفات المطلوبة أولاً
                                    </p>
                                    <p style={{ color: '#64748b', fontSize: '13px', margin: '0 0 14px 0' }}>
                                        لا يمكن رفع إيصال الدفع إلا بعد اختيار التكليفات لحساب إجمالي المبلغ المطلوب
                                    </p>
                                    <button
                                        type="button"
                                        style={{
                                            padding: '8px 20px',
                                            fontSize: '13px',
                                            fontWeight: 600,
                                            cursor: 'pointer',
                                            borderRadius: '8px',
                                            background: '#2563eb',
                                            color: '#ffffff',
                                            border: 'none',
                                            boxShadow: '0 2px 4px rgba(37, 99, 235, 0.2)'
                                        }}
                                        onClick={() => {
                                            const el = document.getElementById('assignments-selection-section');
                                            if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                        }}
                                    >
                                        اختر التكليفات المطلوبة الآن ↑
                                    </button>
                                </div>
                            ) : (
                                <FileUpload
                                    key={serviceId}
                                    onFilesSelected={setReceiptFiles}
                                    maxFileSize={5 * 1024 * 1024}
                                    acceptedFormats={['JPEG', 'JPG', 'PNG', 'WEBP', 'HEIC', 'HEIF', 'BMP', 'GIF']}
                                    buttonLabel={service.id === '10' ? 'رفع الأوراق والمستندات (شهادة ميلاد - صورة شخصية - شهادة التخرج - شهادة التحول الرقمي - صورة تحويل المبلغ)' : 'حمل اسكرين تحويل المبلغ'}
                                />
                            )}
                        </section>
                    )}

                    {!disabledFields.includes('receipt_upload') && service.id === '12' && (
                        <section className={`form-section section-receipt ${(formAttempted && (missingFieldNames.includes('receipt_upload') || missingFieldNames.includes('id_card_upload'))) ? 'error-border' : ''}`}>
                            <h2>رفع الأوراق والمستندات المطلوبة</h2>
                            <FileUpload
                                key={serviceId}
                                onFilesSelected={(files) => {
                                    setReceiptFiles(files);
                                    setIdCardFiles(files);
                                }}
                                maxFileSize={5 * 1024 * 1024}
                                acceptedFormats={['JPEG', 'JPG', 'PNG', 'WEBP', 'HEIC', 'HEIF', 'BMP', 'GIF']}
                                buttonLabel="رفع Screenshot التحويل + صورة البطاقة"
                            />
                        </section>
                    )}


                    {submitMessage && (
                        <div className={`message ${submitMessage.type}`}>
                            {submitMessage.type === 'error' && <AlertCircle size={18} />}
                            <span>{submitMessage.text}</span>
                        </div>
                    )}

                    <div className="form-actions">
                        <button
                            type="button"
                            onClick={onBack}
                            className="cancel-button"
                            disabled={isSubmitting}
                        >
                            إلغاء
                        </button>
                        <button
                            type="submit"
                            className="submit-button"
                            disabled={isSubmitting || (service.id === '5' && selectedAssignments.length === 0)}
                        >
                            {isSubmitting ? 'جاري التقديم...' : 'تقديم الطلب'}
                        </button>
                    </div>
                </div>
            </form >

            {((isSubmitting || uploadProgress.uploading) || (submitMessage?.type === 'success')) && createPortal(
                <div className="loading-overlay-root" dir="rtl">
                    <div className="loading-backdrop"></div>
                    <div className="floating-orbs-container">
                        <div className="floating-orb orb-1"></div>
                        <div className="floating-orb orb-2"></div>
                        <div className="floating-orb orb-3"></div>
                    </div>
                    <div className="loading-modal-wrapper">
                        <div className={`loading-modal ${submitMessage?.type === 'success' ? 'success-state' : ''}`}>
                            {submitMessage?.type === 'success' ? (
                                <div key="success-view" className="modal-state-container success-view">
                                    <div className="success-icon-badge">
                                        <div className="success-glow-ring"></div>
                                        <CheckCircle className="success-icon-animated" size={46} />
                                    </div>
                                    <h3 className="loading-title success-title">
                                        تم تقديم طلبك بنجاح!
                                    </h3>
                                    <p className="loading-subtitle">
                                        تم رفع المستندات وحفظ طلبك في النظام بنجاح، وجاري مراجعته وتأكيده من الإدارة فوراً.
                                    </p>

                                    <button
                                        onClick={handleSuccessRedirect}
                                        className="success-confirm-btn"
                                    >
                                        <span>متابعة إلى لوحة التحكم</span>
                                        <ArrowRight size={18} />
                                    </button>
                                </div>
                            ) : (
                                <div key="loading-view" className="modal-state-container loading-view">
                                    <div className="premium-loader-wrapper">
                                        <div className="loader-glow-aura"></div>
                                        <div className="dual-ring-spinner">
                                            <div className="spinner-ring-outer"></div>
                                            <div className="spinner-ring-inner"></div>
                                            <div className="spinner-center-icon">
                                                <UploadCloud size={26} className="upload-pulse-icon" />
                                            </div>
                                        </div>
                                    </div>

                                    <h3 className="loading-title">
                                        {uploadProgress.progress > 0
                                            ? (receiptFiles.length > 0 ? 'جاري رفع المستندات وتأكيد التحويل' : 'جاري معالجة وتأمين الطلب')
                                            : 'جاري تهيئة الاتصال الآمن'}
                                    </h3>


                                    <div className="modern-progress-box">
                                        <div className="progress-info-row">
                                            <span className="progress-status-label">
                                                <span className="live-dot"></span>
                                                {uploadProgress.progress >= 95 ? 'جاري اللمسات الأخيرة...' : uploadProgress.progress > 0 ? 'جاري الرفع السحابي...' : 'بدء الاتصال...'}
                                            </span>
                                            <span className="progress-number-badge">
                                                {uploadProgress.progress > 0 ? `${uploadProgress.progress}%` : '5%'}
                                            </span>
                                        </div>
                                        <div className="progress-track-sleek">
                                            <div
                                                className="progress-fill-sleek"
                                                style={{ width: `${Math.max(uploadProgress.progress || 5, 8)}%` }}
                                            >
                                                <div className="progress-shimmer"></div>
                                            </div>
                                        </div>
                                    </div>


                                </div>
                            )}
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {showCopyToast && createPortal(
                <div className="copy-toast-container">
                    <div className="copy-toast">
                        <div className="toast-icon">✓</div>
                        <span>تم نسخ الرقم بنجاح</span>
                    </div>
                </div>,
                document.body
            )}
        </div>
    );
};

export default ServiceDetailsPage;