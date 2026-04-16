import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  MapContainer,
  Marker,
  Popup,
  Polyline,
  TileLayer,
  useMapEvents,
} from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import L from 'leaflet';
import { useNavigate } from 'react-router-dom';
import { signOut } from 'firebase/auth';
import { auth, db } from '../firebase';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  where,
} from 'firebase/firestore';

const LOGO_SRC = '/logo1.png';

// Leaflet icons
delete L.Icon.Default.prototype._getIconUrl;

const blueIcon = new L.Icon({
  iconRetinaUrl:
    'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon-2x.png',
  iconUrl:
    'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon.png',
  shadowUrl:
    'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-shadow.png',
  iconSize: [25, 41],
  iconAnchor: [12, 41],
});

const redIcon = new L.Icon({
  iconRetinaUrl:
    'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-red-2x.png',
  iconUrl:
    'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-red.png',
  shadowUrl:
    'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-shadow.png',
  iconSize: [25, 41],
  iconAnchor: [12, 41],
});

const orangeIcon = new L.Icon({
  iconRetinaUrl:
    'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-orange-2x.png',
  iconUrl:
    'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-orange.png',
  shadowUrl:
    'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-shadow.png',
  iconSize: [25, 41],
  iconAnchor: [12, 41],
});

const emptySiteForm = {
  name: '',
  guards: 0,
  patrolsPerShift: 0,
  shiftStart: '',
  shiftEnd: '',
  firearms: false,
  dog: false,
};

const emptyGuardForm = {
  name: '',
  email: '',
  password: '',
  phone: '',
};

const formatDateTime = (value) => {
  if (!value) return 'Just now';
  if (value?.toDate) return value.toDate().toLocaleString();
  if (value instanceof Date) return value.toLocaleString();
  const parsed = new Date(value);
  if (!Number.isNaN(parsed.getTime())) return parsed.toLocaleString();
  return 'Just now';
};

const getTimeMs = (value) => {
  if (!value) return 0;
  if (typeof value === 'number') return value;
  if (value?.toDate) return value.toDate().getTime();
  if (value instanceof Date) return value.getTime();
  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
};

const AdminDashboard = () => {
  const navigate = useNavigate();

  const [sites, setSites] = useState([]);
  const [guards, setGuards] = useState([]);
  const [deployments, setDeployments] = useState([]);
  const [patrols, setPatrols] = useState([]);
  const [panicAlerts, setPanicAlerts] = useState([]);
  const [guardMessages, setGuardMessages] = useState([]);

  const [activeView, setActiveView] = useState('map');

  const [newSiteCoords, setNewSiteCoords] = useState(null);
  const [deploySite, setDeploySite] = useState(null);
  const [selectedGuards, setSelectedGuards] = useState([]);

  const [editingSite, setEditingSite] = useState(null);
  const [selectedPatrol, setSelectedPatrol] = useState(null);

  const [siteFormData, setSiteFormData] = useState(emptySiteForm);
  const [editSiteFormData, setEditSiteFormData] = useState(emptySiteForm);
  const [guardFormData, setGuardFormData] = useState(emptyGuardForm);

  const [selectedGuardForMessage, setSelectedGuardForMessage] = useState(null);
  const [adminMessageText, setAdminMessageText] = useState('');
  const [messageSending, setMessageSending] = useState(false);

  const [replyingToMessage, setReplyingToMessage] = useState(null);
  const [replyText, setReplyText] = useState('');
  const [replySending, setReplySending] = useState(false);

  const audioContextRef = useRef(null);
  const sirenIntervalRef = useRef(null);

  const activePanicAlert = useMemo(
    () => panicAlerts.find((alert) => alert.status === 'open') || null,
    [panicAlerts]
  );

  useEffect(() => {
    fetchSites();
    fetchGuards();
    fetchDeployments();
    fetchPatrols();

    cleanupOldRecords();

    const unsubscribers = [];

    const panicQuery = query(
      collection(db, 'panic_alerts'),
      orderBy('createdAt', 'desc')
    );

    const unsubPanic = onSnapshot(panicQuery, (snap) => {
      const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      setPanicAlerts(items);
    });

    unsubscribers.push(unsubPanic);

    const messagesQuery = query(
      collection(db, 'messages'),
      orderBy('createdAt', 'desc')
    );

    const unsubMessages = onSnapshot(messagesQuery, (snap) => {
      const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      setGuardMessages(items);
    });

    unsubscribers.push(unsubMessages);

    return () => {
      unsubscribers.forEach((fn) => fn && fn());
      stopSiren();
    };
  }, []);

  useEffect(() => {
    if (activePanicAlert) {
      startSiren();
    } else {
      stopSiren();
    }
  }, [activePanicAlert]);

  const cleanupOldRecords = async () => {
    try {
      const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
      const cutoff = Date.now() - THIRTY_DAYS_MS;

      const patrolSnapshot = await getDocs(collection(db, 'patrols'));
      for (const patrolDoc of patrolSnapshot.docs) {
        const data = patrolDoc.data();
        const recordTime = getTimeMs(data.endedAt || data.startedAt || data.createdAt);
        if (recordTime && recordTime < cutoff) {
          await deleteDoc(doc(db, 'patrols', patrolDoc.id));
        }
      }

      const panicSnapshot = await getDocs(collection(db, 'panic_alerts'));
      for (const panicDoc of panicSnapshot.docs) {
        const data = panicDoc.data();
        const recordTime = getTimeMs(
          data.acknowledgedAt || data.createdAt || data.updatedAt
        );
        if (recordTime && recordTime < cutoff) {
          await deleteDoc(doc(db, 'panic_alerts', panicDoc.id));
        }
      }
    } catch (error) {
      console.error('Cleanup error:', error);
    }
  };

  const fetchSites = async () => {
    try {
      const querySnapshot = await getDocs(collection(db, 'sites'));
      setSites(
        querySnapshot.docs.map((siteDoc) => ({
          id: siteDoc.id,
          ...siteDoc.data(),
        }))
      );
    } catch (error) {
      console.error('Error fetching sites:', error);
    }
  };

  const fetchGuards = async () => {
    try {
      const querySnapshot = await getDocs(collection(db, 'guards'));
      setGuards(
        querySnapshot.docs.map((guardDoc) => ({
          id: guardDoc.id,
          ...guardDoc.data(),
        }))
      );
    } catch (error) {
      console.error('Error fetching guards:', error);
    }
  };

  const fetchDeployments = async () => {
    try {
      const q = query(
        collection(db, 'deployments'),
        where('status', '==', 'active')
      );
      const querySnapshot = await getDocs(q);
      setDeployments(
        querySnapshot.docs.map((d) => ({
          id: d.id,
          ...d.data(),
        }))
      );
    } catch (error) {
      console.error('Error fetching deployments:', error);
    }
  };

  const fetchPatrols = async () => {
    try {
      const querySnapshot = await getDocs(collection(db, 'patrols'));
      const list = querySnapshot.docs.map((d) => ({
        id: d.id,
        ...d.data(),
      }));
      list.sort((a, b) => getTimeMs(b.startedAt) - getTimeMs(a.startedAt));
      setPatrols(list);
    } catch (error) {
      console.error('Error fetching patrols:', error);
    }
  };

  const startSiren = async () => {
    if (sirenIntervalRef.current) return;

    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;

      if (!audioContextRef.current) {
        audioContextRef.current = new AudioCtx();
      }

      if (audioContextRef.current.state === 'suspended') {
        await audioContextRef.current.resume();
      }

      sirenIntervalRef.current = setInterval(() => {
        const ctx = audioContextRef.current;
        if (!ctx) return;

        const oscillator = ctx.createOscillator();
        const gainNode = ctx.createGain();

        oscillator.type = 'sawtooth';
        oscillator.frequency.setValueAtTime(700, ctx.currentTime);
        oscillator.frequency.linearRampToValueAtTime(1100, ctx.currentTime + 0.35);
        oscillator.frequency.linearRampToValueAtTime(700, ctx.currentTime + 0.7);

        gainNode.gain.setValueAtTime(0.0001, ctx.currentTime);
        gainNode.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + 0.05);
        gainNode.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.7);

        oscillator.connect(gainNode);
        gainNode.connect(ctx.destination);
        oscillator.start();
        oscillator.stop(ctx.currentTime + 0.72);
      }, 800);
    } catch (error) {
      console.error('Siren audio error:', error);
    }
  };

  const stopSiren = () => {
    if (sirenIntervalRef.current) {
      clearInterval(sirenIntervalRef.current);
      sirenIntervalRef.current = null;
    }
  };

  const getWeekKey = () => {
    const now = new Date();
    const firstDayOfYear = new Date(now.getFullYear(), 0, 1);
    const pastDaysOfYear = (now - firstDayOfYear) / 86400000;
    const week = Math.ceil((pastDaysOfYear + firstDayOfYear.getDay() + 1) / 7);
    return `${now.getFullYear()}-W${week}`;
  };

  const getStatusStyle = (status) => {
    if (status === 'on_duty') {
      return {
        background:
          'linear-gradient(135deg, rgba(37,99,235,0.22), rgba(14,165,233,0.14))',
        color: '#dbeafe',
        border: '1px solid rgba(96,165,250,0.24)',
      };
    }

    if (status === 'off') {
      return {
        background:
          'linear-gradient(135deg, rgba(239,68,68,0.18), rgba(127,29,29,0.14))',
        color: '#fecaca',
        border: '1px solid rgba(248,113,113,0.22)',
      };
    }

    return {
      background:
        'linear-gradient(135deg, rgba(71,85,105,0.20), rgba(30,41,59,0.14))',
      color: '#cbd5e1',
      border: '1px solid rgba(148,163,184,0.18)',
    };
  };

  const handleLogout = async () => {
    try {
      stopSiren();
      await signOut(auth);
      navigate('/login', { replace: true });
    } catch (error) {
      console.error('Logout error:', error);
      alert('Failed to log out.');
    }
  };

  const MapEvents = () => {
    useMapEvents({
      click(e) {
        if (activeView === 'map') {
          setNewSiteCoords(e.latlng);
        }
      },
    });
    return null;
  };

  const handlePhoneChange = (e) => {
    const numericValue = e.target.value.replace(/\D/g, '');
    setGuardFormData((prev) => ({
      ...prev,
      phone: numericValue,
    }));
  };

  const handleSaveSite = async () => {
    if (!siteFormData.name.trim() || !newSiteCoords) {
      alert('Please select a location and enter a site name.');
      return;
    }

    try {
      const newSite = {
        name: siteFormData.name,
        guards: Number(siteFormData.guards),
        patrolsPerShift: Number(siteFormData.patrolsPerShift || 0),
        shiftStart: siteFormData.shiftStart,
        shiftEnd: siteFormData.shiftEnd,
        firearms: siteFormData.firearms,
        dog: siteFormData.dog,
        lat: newSiteCoords.lat,
        lng: newSiteCoords.lng,
      };

      const docRef = await addDoc(collection(db, 'sites'), newSite);

      setSites((prev) => [...prev, { id: docRef.id, ...newSite }]);
      setSiteFormData(emptySiteForm);
      setNewSiteCoords(null);
    } catch (error) {
      console.error('Error saving site:', error);
      alert('Failed to save site.');
    }
  };

  const handleDeleteSite = async (siteId) => {
    try {
      await deleteDoc(doc(db, 'sites', siteId));
      setSites((prev) => prev.filter((site) => site.id !== siteId));
    } catch (error) {
      console.error('Error deleting site:', error);
      alert('Failed to delete site.');
    }
  };

  const openEditSiteModal = (site) => {
    setEditingSite(site);
    setEditSiteFormData({
      name: site.name || '',
      guards: site.guards || 0,
      patrolsPerShift: site.patrolsPerShift || 0,
      shiftStart: site.shiftStart || '',
      shiftEnd: site.shiftEnd || '',
      firearms: !!site.firearms,
      dog: !!site.dog,
    });
  };

  const handleUpdateSite = async () => {
    if (!editingSite) return;

    try {
      const updatedSite = {
        name: editSiteFormData.name,
        guards: Number(editSiteFormData.guards),
        patrolsPerShift: Number(editSiteFormData.patrolsPerShift || 0),
        shiftStart: editSiteFormData.shiftStart,
        shiftEnd: editSiteFormData.shiftEnd,
        firearms: editSiteFormData.firearms,
        dog: editSiteFormData.dog,
      };

      await updateDoc(doc(db, 'sites', editingSite.id), updatedSite);

      setSites((prev) =>
        prev.map((site) =>
          site.id === editingSite.id ? { ...site, ...updatedSite } : site
        )
      );

      setEditingSite(null);
      setEditSiteFormData(emptySiteForm);
    } catch (error) {
      console.error('Error updating site:', error);
      alert('Failed to update site.');
    }
  };

  const handleAddGuard = async () => {
    if (!guardFormData.name.trim()) {
      alert('Please enter the guard name.');
      return;
    }
    if (!guardFormData.email.trim()) {
      alert('Please enter the guard email.');
      return;
    }
    if (!guardFormData.password.trim()) {
      alert('Please enter the guard password.');
      return;
    }
    if (guardFormData.password.length < 4) {
      alert('Password must be at least 4 characters.');
      return;
    }
    if (!guardFormData.phone.trim()) {
      alert('Please enter the phone number.');
      return;
    }

    try {
      const nowIso = new Date().toISOString();

      const newGuard = {
        name: guardFormData.name,
        email: guardFormData.email,
        phone: guardFormData.phone,
        status: 'off_duty',
        currentSiteId: null,
        currentSiteName: '',
        weeklyDeployments: 0,
        shiftActive: false,
        patrolActive: false,
        actionPassword: guardFormData.password,
        createdAt: nowIso,
      };

      const docRef = await addDoc(collection(db, 'guards'), newGuard);

      setGuards((prev) => [...prev, { id: docRef.id, ...newGuard }]);
      setGuardFormData(emptyGuardForm);

      alert('Guard added to Firestore.');
    } catch (error) {
      console.error('Error adding guard:', error);
      alert('Failed to add guard.');
    }
  };

  const getSiteDeploymentCount = (siteId) =>
    deployments.filter((d) => d.siteId === siteId).length;

  const getSiteActiveGuards = (siteId) =>
    guards.filter(
      (guard) => guard.currentSiteId === siteId && guard.status === 'on_duty'
    );

  const parseTimeToday = (timeString) => {
    if (!timeString || !timeString.includes(':')) return null;
    const [hour, minute] = timeString.split(':').map(Number);
    const now = new Date();
    const result = new Date(now);
    result.setHours(hour || 0, minute || 0, 0, 0);
    return result;
  };

  const isShiftActive = (site) => {
    const start = parseTimeToday(site.shiftStart);
    const end = parseTimeToday(site.shiftEnd);
    if (!start || !end) return false;

    const now = new Date();

    if (end > start) {
      return now >= start && now <= end;
    }

    return now >= start || now <= end;
  };

  const getSiteIcon = (site) => {
    const deployedCount = getSiteDeploymentCount(site.id);
    const requiredCount = Number(site.guards || 0);

    if (deployedCount < requiredCount) return redIcon;
    if (isShiftActive(site)) return orangeIcon;
    return blueIcon;
  };

  const getAvailableGuards = () =>
    guards.filter(
      (guard) =>
        guard.status === 'off_duty' &&
        Number(guard.weeklyDeployments || 0) < 10
    );

  const toggleGuardSelection = (guardId) => {
    setSelectedGuards((prev) =>
      prev.includes(guardId)
        ? prev.filter((id) => id !== guardId)
        : [...prev, guardId]
    );
  };

  const openDeployPanel = (site) => {
    setDeploySite(site);
    setSelectedGuards([]);
  };

  const handleConfirmDeployment = async () => {
    if (!deploySite) return;

    if (selectedGuards.length === 0) {
      alert('Please select at least one guard.');
      return;
    }

    try {
      const weekKey = getWeekKey();

      for (const guardId of selectedGuards) {
        const guard = guards.find((g) => g.id === guardId);
        if (!guard) continue;

        const newWeeklyDeployments = Number(guard.weeklyDeployments || 0) + 1;
        const newStatus = newWeeklyDeployments >= 10 ? 'off' : 'on_duty';

        await addDoc(collection(db, 'deployments'), {
          guardId: guard.id,
          guardName: guard.name,
          guardEmail: guard.email || '',
          siteId: deploySite.id,
          siteName: deploySite.name,
          deployedAt: new Date().toISOString(),
          weekKey,
          status: 'active',
        });

        await updateDoc(doc(db, 'guards', guard.id), {
          weeklyDeployments: newWeeklyDeployments,
          status: newStatus,
          currentSiteId: deploySite.id,
          currentSiteName: deploySite.name,
        });
      }

      await fetchGuards();
      await fetchDeployments();
      setDeploySite(null);
      setSelectedGuards([]);
      alert('Guards deployed successfully.');
    } catch (error) {
      console.error('Deployment error:', error);
      alert('Failed to deploy guards.');
    }
  };

  const handleUndeployGuard = async (guard) => {
    try {
      const activeDeploymentQuery = query(
        collection(db, 'deployments'),
        where('guardId', '==', guard.id),
        where('siteId', '==', guard.currentSiteId),
        where('status', '==', 'active')
      );

      const deploymentSnapshot = await getDocs(activeDeploymentQuery);

      for (const deploymentDoc of deploymentSnapshot.docs) {
        await updateDoc(doc(db, 'deployments', deploymentDoc.id), {
          status: 'completed',
          endedAt: new Date().toISOString(),
        });
      }

      await updateDoc(doc(db, 'guards', guard.id), {
        status: 'off_duty',
        currentSiteId: null,
        currentSiteName: '',
        shiftActive: false,
        patrolActive: false,
        activeShiftId: null,
        activePatrolId: null,
        nextPatrolAt: null,
      });

      await fetchGuards();
      await fetchDeployments();
      alert(`${guard.name} undeployed successfully.`);
    } catch (error) {
      console.error('Undeploy error:', error);
      alert('Failed to undeploy guard.');
    }
  };

  const handleSendAdminMessage = async () => {
    if (!selectedGuardForMessage || !adminMessageText.trim()) {
      alert('Select a guard and enter a message.');
      return;
    }

    try {
      setMessageSending(true);

      await addDoc(collection(db, 'admin_messages'), {
        guardId: selectedGuardForMessage.id,
        guardName: selectedGuardForMessage.name,
        siteId: selectedGuardForMessage.currentSiteId || '',
        siteName: selectedGuardForMessage.currentSiteName || '',
        text: adminMessageText.trim(),
        senderRole: 'admin',
        status: 'sent',
        createdAt: serverTimestamp(),
      });

      setAdminMessageText('');
      alert('Message sent to guard.');
    } catch (error) {
      console.error('Admin message error:', error);
      alert('Failed to send message.');
    } finally {
      setMessageSending(false);
    }
  };

  const openQuickReply = (message) => {
    const guard = guards.find((g) => g.id === message.guardId) || {
      id: message.guardId,
      name: message.guardName || 'Guard',
      currentSiteId: message.siteId || '',
      currentSiteName: message.siteName || '',
    };

    setReplyingToMessage(message);
    setSelectedGuardForMessage(guard);
    setReplyText('');
    setActiveView('messages');
  };

  const handleQuickReplySend = async () => {
    if (!replyingToMessage || !replyText.trim()) {
      alert('Enter a reply message.');
      return;
    }

    try {
      setReplySending(true);

      await addDoc(collection(db, 'admin_messages'), {
        guardId: replyingToMessage.guardId,
        guardName: replyingToMessage.guardName || '',
        siteId: replyingToMessage.siteId || '',
        siteName: replyingToMessage.siteName || '',
        text: replyText.trim(),
        senderRole: 'admin',
        status: 'sent',
        replyToMessageId: replyingToMessage.id,
        createdAt: serverTimestamp(),
      });

      setReplyText('');
      setReplyingToMessage(null);
      alert('Reply sent successfully.');
    } catch (error) {
      console.error('Quick reply error:', error);
      alert('Failed to send reply.');
    } finally {
      setReplySending(false);
    }
  };

  const handleAcknowledgePanic = async (alertItem) => {
    try {
      await updateDoc(doc(db, 'panic_alerts', alertItem.id), {
        status: 'acknowledged',
        acknowledgedAt: serverTimestamp(),
        acknowledgedBy: auth.currentUser?.email || 'admin',
      });
    } catch (error) {
      console.error('Acknowledge panic error:', error);
      alert('Failed to acknowledge panic alert.');
    }
  };

  const ViewButton = ({ label, value }) => (
    <button
      className={`og-tab-btn ${activeView === value ? 'active' : ''}`}
      onClick={() => setActiveView(value)}
    >
      {label}
    </button>
  );

  const renderMapView = () => (
    <div className="og-view-shell">
      <div className="og-map-shell">
        <div className="og-section-head">
          <div>
            <div className="og-overline">Operations Map</div>
            <h2 className="og-section-title">Live site coverage</h2>
            <p className="og-section-subtitle">
              Dark map view for site coverage, deployment control, and live staffing status.
            </p>
          </div>

          <div className="og-legend">
            <div className="og-legend-item"><span className="dot red" />Understaffed</div>
            <div className="og-legend-item"><span className="dot orange" />Shift active</div>
            <div className="og-legend-item"><span className="dot blue" />Covered</div>
          </div>
        </div>

        <div className="og-map-card">
          <MapContainer center={[-17.8248, 31.053]} zoom={13} style={styles.map}>
            <TileLayer
              url="https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
              attribution='&copy; OpenStreetMap contributors &copy; CARTO'
            />
            <MapEvents />

            {sites.map((site) => {
              const deployedCount = getSiteDeploymentCount(site.id);
              const shortage = deployedCount < Number(site.guards || 0);
              const activeGuards = getSiteActiveGuards(site.id);
              const shiftOpen = isShiftActive(site);

              return (
                <Marker
                  key={site.id}
                  position={[site.lat, site.lng]}
                  icon={getSiteIcon(site)}
                >
                  <Popup minWidth={430} maxWidth={520}>
                    <div className="og-popup-shell">
                      <div className="og-popup-head">
                        <h3>{site.name}</h3>
                        <span className={`og-status-chip ${shortage ? 'danger' : shiftOpen ? 'warn' : 'ok'}`}>
                          {shortage ? 'Understaffed' : shiftOpen ? 'Shift Active' : 'Covered'}
                        </span>
                      </div>

                      <div className="og-popup-grid">
                        <div className="og-mini-card">
                          <span>Required Guards</span>
                          <strong>{site.guards || 0}</strong>
                        </div>
                        <div className="og-mini-card">
                          <span>Deployed Guards</span>
                          <strong>{deployedCount}</strong>
                        </div>
                        <div className="og-mini-card">
                          <span>Patrols / Shift</span>
                          <strong>{site.patrolsPerShift || 0}</strong>
                        </div>
                        <div className="og-mini-card">
                          <span>Shift</span>
                          <strong>{site.shiftStart || '--:--'} - {site.shiftEnd || '--:--'}</strong>
                        </div>
                      </div>

                      <div className="og-popup-section">
                        <div className="og-popup-label">Equipment</div>
                        <div className="og-popup-text">
                          {site.firearms ? '🔫 Firearm ' : ''}
                          {site.dog ? '🐕 K9' : ''}
                          {!site.firearms && !site.dog ? 'Standard' : ''}
                        </div>
                      </div>

                      <div className="og-popup-section">
                        <div className="og-popup-label">Deployed Guards</div>
                        {activeGuards.length === 0 ? (
                          <div className="og-empty-text">No guards deployed.</div>
                        ) : (
                          <div className="og-inline-list">
                            {activeGuards.map((guard) => (
                              <div key={guard.id} className="og-inline-row">
                                <div>
                                  <div className="og-name dark">{guard.name}</div>
                                  <div className="og-sub dark">{guard.email || 'No email'}</div>
                                </div>
                                <button
                                  className="og-soft-danger-btn"
                                  onClick={() => handleUndeployGuard(guard)}
                                >
                                  Undeploy
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="og-btn-row">
                        <button className="og-primary-small-btn" onClick={() => openDeployPanel(site)}>
                          Deploy
                        </button>
                        <button className="og-secondary-btn" onClick={() => openEditSiteModal(site)}>
                          Edit
                        </button>
                        <button className="og-soft-danger-btn" onClick={() => handleDeleteSite(site.id)}>
                          Delete
                        </button>
                      </div>
                    </div>
                  </Popup>
                </Marker>
              );
            })}

            {newSiteCoords && (
              <Popup
                position={newSiteCoords}
                onClose={() => setNewSiteCoords(null)}
                minWidth={380}
                maxWidth={470}
              >
                <div className="og-form-card">
                  <h4>Add New Site</h4>

                  <input
                    className="og-input"
                    placeholder="Site name"
                    value={siteFormData.name}
                    onChange={(e) =>
                      setSiteFormData({ ...siteFormData, name: e.target.value })
                    }
                  />

                  <input
                    className="og-input"
                    type="number"
                    placeholder="Number of guards"
                    value={siteFormData.guards}
                    onChange={(e) =>
                      setSiteFormData({ ...siteFormData, guards: e.target.value })
                    }
                  />

                  <input
                    className="og-input"
                    type="number"
                    placeholder="Patrols required per shift"
                    value={siteFormData.patrolsPerShift}
                    onChange={(e) =>
                      setSiteFormData({
                        ...siteFormData,
                        patrolsPerShift: e.target.value,
                      })
                    }
                  />

                  <input
                    className="og-input"
                    type="time"
                    value={siteFormData.shiftStart}
                    onChange={(e) =>
                      setSiteFormData({ ...siteFormData, shiftStart: e.target.value })
                    }
                  />

                  <input
                    className="og-input"
                    type="time"
                    value={siteFormData.shiftEnd}
                    onChange={(e) =>
                      setSiteFormData({ ...siteFormData, shiftEnd: e.target.value })
                    }
                  />

                  <label className="og-checkbox-row">
                    <input
                      type="checkbox"
                      checked={siteFormData.firearms}
                      onChange={(e) =>
                        setSiteFormData({ ...siteFormData, firearms: e.target.checked })
                      }
                    />
                    Firearms required
                  </label>

                  <label className="og-checkbox-row">
                    <input
                      type="checkbox"
                      checked={siteFormData.dog}
                      onChange={(e) =>
                        setSiteFormData({ ...siteFormData, dog: e.target.checked })
                      }
                    />
                    Guard dog required
                  </label>

                  <button className="og-primary-btn" onClick={handleSaveSite}>
                    Save Site
                  </button>
                </div>
              </Popup>
            )}
          </MapContainer>
        </div>
      </div>
    </div>
  );

  const renderGuardsView = () => (
    <div className="og-view-shell">
      <div className="og-section-head">
        <div>
          <div className="og-overline">Personnel</div>
          <h2 className="og-section-title">Guard management</h2>
          <p className="og-section-subtitle">
            Add guards, review assignments, and monitor weekly deployment load.
          </p>
        </div>
      </div>

      <div className="og-two-col">
        <div className="og-side-panel">
          <div className="og-panel-head">
            <h3>Add new guard</h3>
            <span>Quick entry</span>
          </div>

          <div className="og-form-stack">
            <input
              className="og-input"
              placeholder="Guard full name"
              value={guardFormData.name}
              onChange={(e) =>
                setGuardFormData({ ...guardFormData, name: e.target.value })
              }
            />
            <input
              className="og-input"
              type="email"
              placeholder="Guard email"
              value={guardFormData.email}
              onChange={(e) =>
                setGuardFormData({ ...guardFormData, email: e.target.value })
              }
            />
            <input
              className="og-input"
              type="password"
              placeholder="Guard password / action password"
              value={guardFormData.password}
              onChange={(e) =>
                setGuardFormData({ ...guardFormData, password: e.target.value })
              }
            />
            <input
              className="og-input"
              type="text"
              inputMode="numeric"
              placeholder="Phone number"
              value={guardFormData.phone}
              onChange={handlePhoneChange}
            />

            <button className="og-primary-btn" onClick={handleAddGuard}>
              Add Guard
            </button>
          </div>
        </div>

        <div className="og-main-panel">
          <div className="og-panel-head og-panel-head-right">
            <h3>All guards</h3>
            <span>{guards.length} total</span>
          </div>

          <div className="og-card-grid">
            {guards.length === 0 ? (
              <div className="og-empty-card">No guards added yet.</div>
            ) : (
              guards.map((guard) => (
                <div key={guard.id} className="og-card">
                  <div className="og-card-top">
                    <div>
                      <div className="og-name">{guard.name}</div>
                      <div className="og-sub">{guard.email || 'No email'}</div>
                      <div className="og-sub">{guard.phone || 'No phone number'}</div>
                    </div>

                    <span
                      style={{
                        ...styles.statusBadge,
                        ...getStatusStyle(guard.status),
                      }}
                    >
                      {guard.status === 'on_duty'
                        ? 'On Duty'
                        : guard.status === 'off'
                        ? 'Off'
                        : 'Off Duty'}
                    </span>
                  </div>

                  <div className="og-meta-grid">
                    <div>
                      <span className="og-meta-label">Assigned Site</span>
                      <span className="og-meta-value">
                        {guard.currentSiteName || 'Unassigned'}
                      </span>
                    </div>
                    <div>
                      <span className="og-meta-label">This Week</span>
                      <span className="og-meta-value">
                        {guard.weeklyDeployments || 0} deployments
                      </span>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );

  const renderPatrolsView = () => (
    <div className="og-view-shell">
      <div className="og-section-head">
        <div>
          <div className="og-overline">Patrol Monitoring</div>
          <h2 className="og-section-title">Patrol list</h2>
          <p className="og-section-subtitle">
            Review patrol history in list view with route access and duration details.
          </p>
        </div>
      </div>

      <div className="og-list-panel">
        <div className="og-list-header">
          <div className="og-list-col wide">Guard</div>
          <div className="og-list-col">Site</div>
          <div className="og-list-col">Start</div>
          <div className="og-list-col">Duration</div>
          <div className="og-list-col">Status</div>
          <div className="og-list-col actions">Action</div>
        </div>

        {patrols.length === 0 ? (
          <div className="og-empty-card">No patrol records yet.</div>
        ) : (
          patrols.map((patrol) => (
            <div key={patrol.id} className="og-list-row">
              <div className="og-list-col wide">
                <div className="og-name">{patrol.guardName || 'Unknown guard'}</div>
                <div className="og-sub">{patrol.guardId || 'No ID'}</div>
              </div>

              <div className="og-list-col">
                <div className="og-list-main">{patrol.siteName || 'Unknown site'}</div>
                <div className="og-sub">{patrol.siteId || 'No site ID'}</div>
              </div>

              <div className="og-list-col">
                <div className="og-list-main">{formatDateTime(patrol.startedAt)}</div>
              </div>

              <div className="og-list-col">
                <div className="og-list-main">
                  {patrol.durationMinutes != null ? `${patrol.durationMinutes} min` : 'N/A'}
                </div>
              </div>

              <div className="og-list-col">
                <span className={`og-status-chip ${patrol.status === 'completed' ? 'ok' : 'warn'}`}>
                  {patrol.status || 'unknown'}
                </span>
              </div>

              <div className="og-list-col actions">
                <button
                  className="og-secondary-btn"
                  onClick={() => setSelectedPatrol(patrol)}
                >
                  View Path
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );

  const renderMessagesView = () => (
    <div className="og-view-shell">
      <div className="og-section-head">
        <div>
          <div className="og-overline">Communication</div>
          <h2 className="og-section-title">Messages</h2>
          <p className="og-section-subtitle">
            Read messages from guards, reply directly, and send new instructions.
          </p>
        </div>
      </div>

      <div className="og-two-col messages">
        <div className="og-side-panel">
          <div className="og-panel-head">
            <h3>{replyingToMessage ? 'Quick reply' : 'New admin message'}</h3>
            <span>{replyingToMessage ? 'Reply mode' : 'Direct to guard'}</span>
          </div>

          {replyingToMessage ? (
            <>
              <div className="og-reply-preview">
                <div className="og-reply-label">Replying to</div>
                <div className="og-name">{replyingToMessage.guardName || 'Guard'}</div>
                <div className="og-sub">{replyingToMessage.siteName || 'No site'}</div>
                <div className="og-reply-bubble">{replyingToMessage.text}</div>
              </div>

              <textarea
                className="og-textarea"
                placeholder="Type your reply..."
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
              />

              <div className="og-btn-row">
                <button
                  className="og-secondary-btn"
                  onClick={() => {
                    setReplyingToMessage(null);
                    setReplyText('');
                  }}
                >
                  Cancel
                </button>

                <button
                  className="og-primary-btn"
                  onClick={handleQuickReplySend}
                  disabled={replySending}
                >
                  {replySending ? 'Sending...' : 'Send Reply'}
                </button>
              </div>
            </>
          ) : (
            <>
              <select
                className="og-input"
                value={selectedGuardForMessage?.id || ''}
                onChange={(e) => {
                  const guard = guards.find((g) => g.id === e.target.value) || null;
                  setSelectedGuardForMessage(guard);
                }}
              >
                <option value="">Select guard</option>
                {guards.map((guard) => (
                  <option key={guard.id} value={guard.id}>
                    {guard.name}
                  </option>
                ))}
              </select>

              <textarea
                className="og-textarea"
                placeholder="Write a message to a guard..."
                value={adminMessageText}
                onChange={(e) => setAdminMessageText(e.target.value)}
              />

              <button
                className="og-primary-btn"
                onClick={handleSendAdminMessage}
                disabled={messageSending}
              >
                {messageSending ? 'Sending...' : 'Send Message'}
              </button>
            </>
          )}
        </div>

        <div className="og-main-panel">
          <div className="og-panel-head og-panel-head-right">
            <h3>Incoming guard messages</h3>
            <span>{guardMessages.length} items</span>
          </div>

          <div className="og-message-feed">
            {guardMessages.length === 0 ? (
              <div className="og-empty-card">No guard messages yet.</div>
            ) : (
              guardMessages.map((message) => (
                <div key={message.id} className="og-message-card">
                  <div className="og-message-top">
                    <div>
                      <div className="og-name">{message.guardName || 'Unknown guard'}</div>
                      <div className="og-sub">{message.siteName || 'No site'}</div>
                    </div>
                    <div className="og-message-actions">
                      <div className="og-role-chip">Guard</div>
                      <button
                        className="og-primary-small-btn"
                        onClick={() => openQuickReply(message)}
                      >
                        Reply
                      </button>
                    </div>
                  </div>

                  <div className="og-message-text">{message.text}</div>
                  <div className="og-sub">{formatDateTime(message.createdAt)}</div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div style={styles.page}>
      <style>{`
        .og-app-shell {
          max-width: 1520px;
          margin: 0 auto;
        }

        .og-header {
          background: linear-gradient(180deg, rgba(14,22,38,0.94), rgba(8,10,18,0.94));
          border: 1px solid rgba(59,130,246,0.12);
          border-radius: 28px;
          box-shadow: 0 20px 50px rgba(0,0,0,0.34);
          padding: 24px;
          margin-bottom: 22px;
        }

        .og-header-top {
          display: flex;
          justify-content: space-between;
          align-items: flex-start;
          gap: 20px;
          flex-wrap: wrap;
        }

        .og-brand {
          display: flex;
          gap: 16px;
          align-items: flex-start;
          max-width: 760px;
        }

        .og-logo-box {
          width: 88px;
          height: 88px;
          border-radius: 22px;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 8px;
          flex-shrink: 0;
        }

        .og-logo-box img {
          width: 100%;
          height: 100%;
          object-fit: contain;
          filter: drop-shadow(0 8px 18px rgba(0,0,0,0.22));
        }

        .og-overline {
          font-size: 12px;
          text-transform: uppercase;
          letter-spacing: .12em;
          font-weight: 800;
          color: #7dd3fc;
          margin-bottom: 8px;
        }

        .og-title {
          margin: 0 0 8px 0;
          font-size: 38px;
          font-weight: 800;
          letter-spacing: -.04em;
          color: #f8fafc;
          line-height: 1.02;
        }

        .og-subtitle {
          margin: 0;
          font-size: 15px;
          line-height: 1.65;
          color: #94a3b8;
          max-width: 700px;
        }

        .og-header-stats {
          display: flex;
          gap: 12px;
          flex-wrap: wrap;
          justify-content: flex-end;
        }

        .og-stat-card {
          min-width: 140px;
          border-radius: 20px;
          padding: 16px 18px;
          background: linear-gradient(180deg, rgba(15,23,42,0.92), rgba(18,28,48,0.92));
          border: 1px solid rgba(59,130,246,0.14);
          box-shadow: inset 0 1px 0 rgba(255,255,255,0.02), 0 10px 24px rgba(0,0,0,0.2);
        }

        .og-stat-card.red {
          border-color: rgba(239,68,68,0.14);
        }

        .og-stat-label {
          font-size: 12px;
          color: #60a5fa;
          margin-bottom: 6px;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: .08em;
        }

        .og-stat-card.red .og-stat-label {
          color: #f87171;
        }

        .og-stat-value {
          font-size: 30px;
          font-weight: 800;
          letter-spacing: -.04em;
          color: #f8fafc;
        }

        .og-nav {
          display: flex;
          gap: 10px;
          flex-wrap: wrap;
          align-items: center;
          margin-top: 18px;
        }

        .og-tab-btn {
          border: 1px solid rgba(59,130,246,0.14);
          border-radius: 999px;
          padding: 12px 16px;
          background: linear-gradient(180deg, rgba(15,23,42,0.86), rgba(18,28,48,0.86));
          color: #cbd5e1;
          font-weight: 800;
          font-size: 14px;
          cursor: pointer;
          transition: transform .2s ease, box-shadow .24s ease, background .24s ease, color .24s ease, border-color .24s ease;
          box-shadow: 0 8px 18px rgba(0,0,0,0.18);
        }

        .og-tab-btn:hover {
          transform: translateY(-1px);
          border-color: rgba(59,130,246,0.28);
          color: #ffffff;
          box-shadow: 0 12px 22px rgba(29,78,216,0.16);
        }

        .og-tab-btn.active {
          background: linear-gradient(135deg, #1d4ed8 0%, #2563eb 55%, #0ea5e9 100%);
          color: #ffffff;
          border-color: rgba(96,165,250,0.4);
          box-shadow: 0 16px 28px rgba(37,99,235,0.28);
        }

        .og-logout-btn {
          border: none;
          border-radius: 999px;
          padding: 12px 16px;
          background: linear-gradient(135deg, #0f172a, #1e293b);
          color: #fff;
          font-weight: 800;
          font-size: 14px;
          cursor: pointer;
          box-shadow: 0 12px 22px rgba(0,0,0,0.24);
          transition: transform .2s ease, box-shadow .24s ease;
          margin-left: auto;
        }

        .og-logout-btn:hover {
          transform: translateY(-1px);
          box-shadow: 0 18px 28px rgba(0,0,0,0.32);
        }

        .og-view-shell {
          width: 100%;
        }

        .og-section-head {
          display: flex;
          justify-content: space-between;
          align-items: flex-start;
          gap: 18px;
          flex-wrap: wrap;
          margin-bottom: 18px;
        }

        .og-section-title {
          margin: 0 0 8px 0;
          font-size: 30px;
          line-height: 1.05;
          font-weight: 800;
          letter-spacing: -.04em;
          color: #f8fafc;
        }

        .og-section-subtitle {
          margin: 0;
          font-size: 15px;
          line-height: 1.65;
          color: #94a3b8;
          max-width: 760px;
        }

        .og-map-shell,
        .og-side-panel,
        .og-main-panel,
        .og-list-panel {
          background: linear-gradient(180deg, rgba(10,15,28,0.94), rgba(13,20,36,0.94));
          border: 1px solid rgba(59,130,246,0.12);
          box-shadow: 0 18px 50px rgba(0,0,0,0.28);
          border-radius: 28px;
        }

        .og-map-shell {
          padding: 18px;
        }

        .og-map-card {
          overflow: hidden;
          border-radius: 22px;
          border: 1px solid rgba(59,130,246,0.1);
        }

        .og-legend {
          display: flex;
          gap: 12px;
          flex-wrap: wrap;
          align-items: center;
        }

        .og-legend-item {
          display: flex;
          align-items: center;
          gap: 8px;
          background: linear-gradient(180deg, rgba(15,23,42,0.86), rgba(18,28,48,0.86));
          border: 1px solid rgba(59,130,246,0.12);
          border-radius: 999px;
          padding: 10px 12px;
          font-size: 13px;
          color: #cbd5e1;
          font-weight: 700;
        }

        .og-legend-item .dot {
          width: 10px;
          height: 10px;
          border-radius: 999px;
          display: inline-block;
        }

        .og-legend-item .dot.red { background: #ef4444; }
        .og-legend-item .dot.orange { background: #f59e0b; }
        .og-legend-item .dot.blue { background: #3b82f6; }

        .og-two-col {
          display: grid;
          grid-template-columns: 380px 1fr;
          gap: 18px;
          align-items: start;
        }

        .og-two-col.messages {
          grid-template-columns: 420px 1fr;
        }

        .og-side-panel,
        .og-main-panel {
          padding: 22px;
        }

        .og-side-panel {
          position: sticky;
          top: 16px;
        }

        .og-panel-head,
        .og-panel-head-right {
          display: flex;
          justify-content: space-between;
          align-items: flex-start;
          gap: 12px;
          margin-bottom: 18px;
        }

        .og-panel-head h3,
        .og-panel-head-right h3 {
          margin: 0;
          font-size: 22px;
          font-weight: 800;
          letter-spacing: -.03em;
          color: #f8fafc;
        }

        .og-panel-head span,
        .og-panel-head-right span {
          font-size: 12px;
          font-weight: 800;
          border-radius: 999px;
          padding: 8px 10px;
          background: linear-gradient(135deg, rgba(30,64,175,0.28), rgba(14,165,233,0.18));
          color: #93c5fd;
          border: 1px solid rgba(96,165,250,0.16);
        }

        .og-form-stack {
          display: flex;
          flex-direction: column;
          gap: 10px;
        }

        .og-input,
        .og-textarea {
          width: 100%;
          box-sizing: border-box;
          border-radius: 16px;
          border: 1px solid rgba(59,130,246,0.12);
          background: linear-gradient(180deg, rgba(15,23,42,0.92), rgba(18,28,48,0.92));
          padding: 13px 14px;
          font-size: 14px;
          color: #f8fafc;
          outline: none;
          transition: border-color .2s ease, box-shadow .2s ease;
        }

        .og-input::placeholder,
        .og-textarea::placeholder {
          color: #64748b;
        }

        .og-input:focus,
        .og-textarea:focus {
          border-color: rgba(59,130,246,0.4);
          box-shadow: 0 0 0 4px rgba(37,99,235,0.14);
        }

        .og-textarea {
          min-height: 130px;
          resize: vertical;
        }

        .og-primary-btn,
        .og-primary-small-btn,
        .og-secondary-btn,
        .og-soft-danger-btn {
          cursor: pointer;
          font-weight: 800;
          transition: transform .2s ease, box-shadow .24s ease, background .24s ease, border-color .24s ease;
        }

        .og-primary-btn,
        .og-primary-small-btn {
          border: none;
          color: #fff;
          background: linear-gradient(135deg, #1d4ed8 0%, #2563eb 55%, #0ea5e9 100%);
          box-shadow: 0 14px 26px rgba(37,99,235,0.24);
        }

        .og-primary-btn {
          border-radius: 16px;
          padding: 14px 16px;
          font-size: 14px;
        }

        .og-primary-small-btn {
          border-radius: 14px;
          padding: 10px 14px;
          font-size: 13px;
        }

        .og-primary-btn:hover,
        .og-primary-small-btn:hover {
          transform: translateY(-1px);
          box-shadow: 0 18px 30px rgba(37,99,235,0.32);
        }

        .og-secondary-btn {
          border-radius: 14px;
          padding: 10px 14px;
          font-size: 13px;
          color: #cbd5e1;
          background: linear-gradient(180deg, rgba(15,23,42,0.9), rgba(18,28,48,0.9));
          border: 1px solid rgba(59,130,246,0.12);
          box-shadow: 0 10px 20px rgba(0,0,0,0.18);
        }

        .og-secondary-btn:hover {
          color: #ffffff;
          border-color: rgba(96,165,250,0.22);
          box-shadow: 0 14px 24px rgba(29,78,216,0.14);
        }

        .og-soft-danger-btn {
          border-radius: 14px;
          padding: 10px 14px;
          font-size: 13px;
          color: #fda4af;
          background: linear-gradient(180deg, rgba(69,10,10,0.92), rgba(88,28,28,0.92));
          border: 1px solid rgba(239,68,68,0.16);
          box-shadow: 0 10px 20px rgba(0,0,0,0.18);
        }

        .og-soft-danger-btn:hover {
          color: #fecaca;
          box-shadow: 0 14px 24px rgba(239,68,68,0.14);
        }

        .og-card-grid {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
          gap: 16px;
        }

        .og-card {
          background: linear-gradient(180deg, rgba(15,23,42,0.92), rgba(18,28,48,0.92));
          border: 1px solid rgba(59,130,246,0.12);
          border-radius: 22px;
          padding: 18px;
          box-shadow: 0 12px 26px rgba(0,0,0,0.22);
          transition: transform .22s ease, box-shadow .24s ease, border-color .24s ease;
        }

        .og-card:hover {
          transform: translateY(-2px);
          border-color: rgba(96,165,250,0.2);
          box-shadow: 0 18px 30px rgba(0,0,0,0.28);
        }

        .og-card-top {
          display: flex;
          justify-content: space-between;
          align-items: flex-start;
          gap: 12px;
          margin-bottom: 14px;
        }

        .og-name {
          font-size: 16px;
          font-weight: 800;
          color: #f8fafc;
        }

        .og-name.dark {
          color: #0f172a;
        }

        .og-sub {
          font-size: 13px;
          color: #94a3b8;
          margin-top: 3px;
        }

        .og-sub.dark {
          color: #64748b;
        }

        .og-meta-grid {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 12px;
        }

        .og-meta-label {
          display: block;
          font-size: 11px;
          color: #64748b;
          text-transform: uppercase;
          letter-spacing: .08em;
          font-weight: 800;
          margin-bottom: 5px;
        }

        .og-meta-value {
          display: block;
          font-size: 14px;
          color: #e2e8f0;
          font-weight: 700;
        }

        .og-list-panel {
          padding: 18px;
          overflow: hidden;
        }

        .og-list-header,
        .og-list-row {
          display: grid;
          grid-template-columns: 1.2fr 1fr 1fr .7fr .7fr .8fr;
          gap: 14px;
          align-items: center;
        }

        .og-list-header {
          padding: 14px 16px;
          background: linear-gradient(180deg, rgba(15,23,42,0.9), rgba(18,28,48,0.9));
          border: 1px solid rgba(59,130,246,0.12);
          border-radius: 18px;
          margin-bottom: 12px;
        }

        .og-list-row {
          padding: 14px 16px;
          background: linear-gradient(180deg, rgba(12,18,32,0.88), rgba(15,23,42,0.88));
          border: 1px solid rgba(59,130,246,0.08);
          border-radius: 18px;
          margin-bottom: 10px;
          transition: transform .2s ease, border-color .24s ease, box-shadow .24s ease;
        }

        .og-list-row:hover {
          transform: translateY(-1px);
          border-color: rgba(96,165,250,0.16);
          box-shadow: 0 12px 24px rgba(0,0,0,0.24);
        }

        .og-list-col {
          min-width: 0;
          color: #cbd5e1;
          font-size: 14px;
        }

        .og-list-col.wide {
          min-width: 180px;
        }

        .og-list-col.actions {
          display: flex;
          justify-content: flex-end;
        }

        .og-list-main {
          color: #f8fafc;
          font-weight: 700;
        }

        .og-message-feed {
          display: flex;
          flex-direction: column;
          gap: 14px;
        }

        .og-message-card {
          background: linear-gradient(180deg, rgba(15,23,42,0.92), rgba(18,28,48,0.92));
          border: 1px solid rgba(59,130,246,0.12);
          border-radius: 22px;
          padding: 16px;
          box-shadow: 0 12px 24px rgba(0,0,0,0.22);
          transition: transform .22s ease, box-shadow .24s ease, border-color .24s ease;
        }

        .og-message-card:hover {
          transform: translateY(-2px);
          border-color: rgba(96,165,250,0.18);
        }

        .og-message-top {
          display: flex;
          justify-content: space-between;
          gap: 10px;
          align-items: flex-start;
          margin-bottom: 8px;
        }

        .og-message-actions {
          display: flex;
          gap: 8px;
          align-items: center;
          flex-wrap: wrap;
        }

        .og-role-chip {
          font-size: 12px;
          font-weight: 800;
          color: #bfdbfe;
          background: linear-gradient(135deg, rgba(30,64,175,0.26), rgba(14,165,233,0.16));
          border-radius: 999px;
          padding: 7px 10px;
          border: 1px solid rgba(96,165,250,0.14);
        }

        .og-message-text {
          font-size: 14px;
          line-height: 1.55;
          color: #e2e8f0;
          margin-bottom: 8px;
        }

        .og-empty-card {
          min-height: 140px;
          display: flex;
          align-items: center;
          justify-content: center;
          border-radius: 22px;
          border: 1px dashed rgba(59,130,246,0.18);
          background: linear-gradient(180deg, rgba(15,23,42,0.7), rgba(18,28,48,0.7));
          color: #64748b;
          font-weight: 700;
        }

        .og-popup-shell {
          min-width: 420px;
          max-width: 500px;
          padding: 6px 4px;
          color: #0f172a;
        }

        .og-popup-head {
          display: flex;
          justify-content: space-between;
          align-items: flex-start;
          gap: 12px;
          margin-bottom: 14px;
        }

        .og-popup-head h3 {
          margin: 0;
          font-size: 20px;
          font-weight: 800;
          color: #0f172a;
        }

        .og-status-chip {
          font-size: 12px;
          font-weight: 800;
          padding: 7px 10px;
          border-radius: 999px;
        }

        .og-status-chip.danger {
          background: linear-gradient(135deg, rgba(239,68,68,0.14), rgba(239,68,68,0.06));
          color: #b42318;
        }

        .og-status-chip.warn {
          background: linear-gradient(135deg, rgba(245,158,11,0.16), rgba(245,158,11,0.08));
          color: #b54708;
        }

        .og-status-chip.ok {
          background: linear-gradient(135deg, rgba(59,130,246,0.14), rgba(59,130,246,0.06));
          color: #175cd3;
        }

        .og-popup-grid {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 10px;
          margin-bottom: 14px;
        }

        .og-mini-card {
          display: flex;
          flex-direction: column;
          gap: 5px;
          background: linear-gradient(180deg, #ffffff, #f8fafc);
          border: 1px solid rgba(148,163,184,0.12);
          border-radius: 16px;
          padding: 12px;
        }

        .og-mini-card span {
          font-size: 11px;
          color: #64748b;
          text-transform: uppercase;
          letter-spacing: .08em;
          font-weight: 800;
        }

        .og-mini-card strong {
          font-size: 15px;
          font-weight: 800;
          color: #0f172a;
        }

        .og-popup-section {
          margin-bottom: 14px;
        }

        .og-popup-label {
          font-size: 12px;
          color: #64748b;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: .08em;
          margin-bottom: 8px;
        }

        .og-popup-text {
          font-size: 14px;
          color: #0f172a;
          font-weight: 700;
        }

        .og-inline-list {
          display: flex;
          flex-direction: column;
          gap: 8px;
        }

        .og-inline-row {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 10px;
          padding: 10px 12px;
          border-radius: 16px;
          background: linear-gradient(180deg, #ffffff, #f8fafc);
          border: 1px solid rgba(148,163,184,0.12);
        }

        .og-btn-row {
          display: flex;
          gap: 8px;
          margin-top: 16px;
          flex-wrap: wrap;
        }

        .og-form-card h4 {
          margin: 0 0 10px 0;
          font-size: 19px;
          font-weight: 800;
          color: #0f172a;
        }

        .og-checkbox-row {
          display: flex;
          align-items: center;
          gap: 10px;
          font-size: 14px;
          color: #334155;
          font-weight: 600;
        }

        .og-reply-preview {
          background: linear-gradient(180deg, rgba(15,23,42,0.88), rgba(18,28,48,0.88));
          border: 1px solid rgba(59,130,246,0.12);
          border-radius: 18px;
          padding: 14px;
          margin-bottom: 12px;
        }

        .og-reply-label {
          font-size: 11px;
          text-transform: uppercase;
          letter-spacing: .08em;
          font-weight: 800;
          color: #60a5fa;
          margin-bottom: 8px;
        }

        .og-reply-bubble {
          margin-top: 10px;
          padding: 12px;
          border-radius: 14px;
          background: rgba(255,255,255,0.04);
          color: #e2e8f0;
          line-height: 1.55;
        }

        @media (max-width: 1180px) {
          .og-two-col,
          .og-two-col.messages {
            grid-template-columns: 1fr;
          }

          .og-side-panel {
            position: static;
          }

          .og-list-header,
          .og-list-row {
            grid-template-columns: 1fr;
          }

          .og-list-col.actions {
            justify-content: flex-start;
          }
        }

        @media (max-width: 860px) {
          .og-title {
            font-size: 30px;
          }

          .og-header-top {
            flex-direction: column;
          }

          .og-nav {
            width: 100%;
          }

          .og-logout-btn {
            margin-left: 0;
            width: 100%;
          }
        }
      `}</style>

      <div className="og-app-shell">
        <header className="og-header">
          <div className="og-header-top">
            <div className="og-brand">
              <div className="og-logo-box">
                <img src={LOGO_SRC} alt="OneGuard logo" />
              </div>

              <div>
                <div className="og-overline">Security Operations</div>
                <h1 className="og-title">OneGuard Control Center</h1>
                <p className="og-subtitle">
                  Dark operations dashboard for sites, patrols, direct replies, and emergency response.
                </p>
              </div>
            </div>

            <div className="og-header-stats">
              <div className="og-stat-card">
                <div className="og-stat-label">Sites</div>
                <div className="og-stat-value">{sites.length}</div>
              </div>

              <div className="og-stat-card">
                <div className="og-stat-label">Guards</div>
                <div className="og-stat-value">{guards.length}</div>
              </div>

              <div className="og-stat-card red">
                <div className="og-stat-label">Open Alerts</div>
                <div className="og-stat-value">
                  {panicAlerts.filter((a) => a.status === 'open').length}
                </div>
              </div>
            </div>
          </div>

          <div className="og-nav">
            <ViewButton label="Map View" value="map" />
            <ViewButton label="Guards" value="guards" />
            <ViewButton label="Patrols" value="patrols" />
            <ViewButton label="Messages" value="messages" />

            <button className="og-logout-btn" onClick={handleLogout}>
              Log Out
            </button>
          </div>
        </header>

        <main>
          {activeView === 'map' && renderMapView()}
          {activeView === 'guards' && renderGuardsView()}
          {activeView === 'patrols' && renderPatrolsView()}
          {activeView === 'messages' && renderMessagesView()}
        </main>
      </div>

      {deploySite && (
        <div style={styles.overlay}>
          <div style={styles.modal}>
            <div style={styles.modalHeader}>
              <div>
                <p style={styles.modalEyebrow}>Deploy Guards</p>
                <h2 style={styles.modalTitle}>{deploySite.name}</h2>
              </div>
              <button
                style={styles.closeBtn}
                onClick={() => {
                  setDeploySite(null);
                  setSelectedGuards([]);
                }}
              >
                ✕
              </button>
            </div>

            <p style={styles.modalText}>
              Select guards who are off duty and available for deployment.
            </p>

            <div style={styles.guardList}>
              {getAvailableGuards().length === 0 ? (
                <p style={styles.emptyText}>No available guards found.</p>
              ) : (
                getAvailableGuards().map((guard) => (
                  <label key={guard.id} style={styles.guardRow}>
                    <input
                      type="checkbox"
                      checked={selectedGuards.includes(guard.id)}
                      onChange={() => toggleGuardSelection(guard.id)}
                    />
                    <div>
                      <div style={styles.guardName}>{guard.name}</div>
                      <div style={styles.guardMetaInline}>{guard.email || 'No email'}</div>
                      <div style={styles.guardMetaInline}>
                        Weekly deployments: {guard.weeklyDeployments || 0}
                      </div>
                    </div>
                  </label>
                ))
              )}
            </div>

            <div style={styles.modalActions}>
              <button
                className="og-secondary-btn"
                onClick={() => {
                  setDeploySite(null);
                  setSelectedGuards([]);
                }}
              >
                Cancel
              </button>
              <button className="og-primary-btn" onClick={handleConfirmDeployment}>
                Confirm Deployment
              </button>
            </div>
          </div>
        </div>
      )}

      {editingSite && (
        <div style={styles.overlay}>
          <div style={styles.modal}>
            <div style={styles.modalHeader}>
              <div>
                <p style={styles.modalEyebrow}>Edit Site</p>
                <h2 style={styles.modalTitle}>{editingSite.name}</h2>
              </div>
              <button style={styles.closeBtn} onClick={() => setEditingSite(null)}>
                ✕
              </button>
            </div>

            <div style={styles.guardForm}>
              <input
                className="og-input"
                placeholder="Site name"
                value={editSiteFormData.name}
                onChange={(e) =>
                  setEditSiteFormData({ ...editSiteFormData, name: e.target.value })
                }
              />

              <input
                className="og-input"
                type="number"
                placeholder="Number of guards"
                value={editSiteFormData.guards}
                onChange={(e) =>
                  setEditSiteFormData({ ...editSiteFormData, guards: e.target.value })
                }
              />

              <input
                className="og-input"
                type="number"
                placeholder="Patrols required per shift"
                value={editSiteFormData.patrolsPerShift}
                onChange={(e) =>
                  setEditSiteFormData({
                    ...editSiteFormData,
                    patrolsPerShift: e.target.value,
                  })
                }
              />

              <input
                className="og-input"
                type="time"
                value={editSiteFormData.shiftStart}
                onChange={(e) =>
                  setEditSiteFormData({
                    ...editSiteFormData,
                    shiftStart: e.target.value,
                  })
                }
              />

              <input
                className="og-input"
                type="time"
                value={editSiteFormData.shiftEnd}
                onChange={(e) =>
                  setEditSiteFormData({
                    ...editSiteFormData,
                    shiftEnd: e.target.value,
                  })
                }
              />

              <label className="og-checkbox-row">
                <input
                  type="checkbox"
                  checked={editSiteFormData.firearms}
                  onChange={(e) =>
                    setEditSiteFormData({
                      ...editSiteFormData,
                      firearms: e.target.checked,
                    })
                  }
                />
                Firearms required
              </label>

              <label className="og-checkbox-row">
                <input
                  type="checkbox"
                  checked={editSiteFormData.dog}
                  onChange={(e) =>
                    setEditSiteFormData({
                      ...editSiteFormData,
                      dog: e.target.checked,
                    })
                  }
                />
                Guard dog required
              </label>
            </div>

            <div style={styles.modalActions}>
              <button className="og-secondary-btn" onClick={() => setEditingSite(null)}>
                Cancel
              </button>
              <button className="og-primary-btn" onClick={handleUpdateSite}>
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}

      {selectedPatrol && (
        <div style={styles.overlay}>
          <div style={styles.largeModal}>
            <div style={styles.modalHeader}>
              <div>
                <p style={styles.modalEyebrow}>Patrol Path</p>
                <h2 style={styles.modalTitle}>{selectedPatrol.siteName || 'Patrol'}</h2>
              </div>
              <button style={styles.closeBtn} onClick={() => setSelectedPatrol(null)}>
                ✕
              </button>
            </div>

            <div style={styles.patrolSummary}>
              <div style={styles.darkMiniCard}>
                <span style={styles.darkMiniLabel}>Guard</span>
                <strong style={styles.darkMiniValue}>
                  {selectedPatrol.guardName || 'Unknown'}
                </strong>
              </div>
              <div style={styles.darkMiniCard}>
                <span style={styles.darkMiniLabel}>Duration</span>
                <strong style={styles.darkMiniValue}>
                  {selectedPatrol.durationMinutes != null
                    ? `${selectedPatrol.durationMinutes} min`
                    : 'N/A'}
                </strong>
              </div>
            </div>

            <div style={styles.patrolMapWrapper}>
              <MapContainer
                center={
                  selectedPatrol.path && selectedPatrol.path.length > 0
                    ? [selectedPatrol.path[0].lat, selectedPatrol.path[0].lng]
                    : [-17.8248, 31.053]
                }
                zoom={15}
                style={styles.patrolMap}
              >
                <TileLayer
                  url="https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
                  attribution='&copy; OpenStreetMap contributors &copy; CARTO'
                />

                {selectedPatrol.path && selectedPatrol.path.length > 0 && (
                  <>
                    <Marker
                      position={[
                        selectedPatrol.path[0].lat,
                        selectedPatrol.path[0].lng,
                      ]}
                    />
                    <Polyline
                      positions={selectedPatrol.path.map((point) => [point.lat, point.lng])}
                    />
                    <Marker
                      position={[
                        selectedPatrol.path[selectedPatrol.path.length - 1].lat,
                        selectedPatrol.path[selectedPatrol.path.length - 1].lng,
                      ]}
                    />
                  </>
                )}
              </MapContainer>
            </div>
          </div>
        </div>
      )}

      {activePanicAlert && (
        <div style={styles.panicOverlay}>
          <div style={styles.panicPopup}>
            <div style={styles.panicHeader}>🚨 EMERGENCY PANIC ALERT 🚨</div>

            <div style={styles.panicBody}>
              <div style={styles.panicRow}>
                <span style={styles.panicLabel}>Guard</span>
                <span style={styles.panicValue}>
                  {activePanicAlert.guardName || 'Unknown'}
                </span>
              </div>

              <div style={styles.panicRow}>
                <span style={styles.panicLabel}>Site</span>
                <span style={styles.panicValue}>
                  {activePanicAlert.siteName || 'Unknown'}
                </span>
              </div>

              <div style={styles.panicRow}>
                <span style={styles.panicLabel}>Time</span>
                <span style={styles.panicValue}>
                  {formatDateTime(activePanicAlert.createdAt)}
                </span>
              </div>

              <div style={styles.panicRow}>
                <span style={styles.panicLabel}>Location</span>
                <span style={styles.panicValue}>
                  {activePanicAlert.coords
                    ? `${activePanicAlert.coords.lat?.toFixed?.(5) || activePanicAlert.coords.lat}, ${activePanicAlert.coords.lng?.toFixed?.(5) || activePanicAlert.coords.lng}`
                    : 'Unavailable'}
                </span>
              </div>

              <div style={styles.panicMessageBox}>
                {activePanicAlert.message || 'Emergency alert triggered.'}
              </div>
            </div>

            <div style={styles.panicActions}>
              <button
                style={styles.panicAckBtn}
                onClick={() => handleAcknowledgePanic(activePanicAlert)}
              >
                Acknowledge Alert
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const styles = {
  page: {
    minHeight: '100vh',
    background:
      'radial-gradient(circle at top left, rgba(37,99,235,0.10), transparent 26%), radial-gradient(circle at top right, rgba(14,165,233,0.08), transparent 28%), linear-gradient(180deg, #050816 0%, #0b1120 100%)',
    fontFamily:
      '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "Segoe UI", sans-serif',
    padding: '18px',
    color: '#e2e8f0',
  },
  map: {
    height: '74vh',
    width: '100%',
  },
  overlay: {
    position: 'fixed',
    inset: 0,
    background: 'rgba(2,6,23,0.68)',
    backdropFilter: 'blur(10px)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 3000,
    padding: '24px',
  },
  modal: {
    width: '100%',
    maxWidth: '580px',
    background: 'linear-gradient(180deg, rgba(10,15,28,0.96), rgba(13,20,36,0.96))',
    borderRadius: '28px',
    border: '1px solid rgba(59,130,246,0.14)',
    boxShadow: '0 28px 80px rgba(0,0,0,0.42)',
    padding: '24px',
    color: '#e2e8f0',
  },
  largeModal: {
    width: '100%',
    maxWidth: '940px',
    background: 'linear-gradient(180deg, rgba(10,15,28,0.96), rgba(13,20,36,0.96))',
    borderRadius: '28px',
    border: '1px solid rgba(59,130,246,0.14)',
    boxShadow: '0 28px 80px rgba(0,0,0,0.42)',
    padding: '24px',
    color: '#e2e8f0',
  },
  modalHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: '16px',
    marginBottom: '12px',
  },
  modalEyebrow: {
    margin: 0,
    fontSize: '12px',
    color: '#7dd3fc',
    textTransform: 'uppercase',
    letterSpacing: '0.12em',
    fontWeight: '800',
  },
  modalTitle: {
    margin: '6px 0 0 0',
    fontSize: '28px',
    fontWeight: '800',
    letterSpacing: '-0.03em',
    color: '#f8fafc',
  },
  modalText: {
    color: '#94a3b8',
    fontSize: '15px',
    lineHeight: 1.55,
    marginBottom: '18px',
  },
  closeBtn: {
    border: 'none',
    background: 'linear-gradient(180deg, rgba(15,23,42,0.9), rgba(18,28,48,0.9))',
    width: '38px',
    height: '38px',
    borderRadius: '999px',
    cursor: 'pointer',
    fontSize: '16px',
    color: '#cbd5e1',
    boxShadow: '0 10px 20px rgba(0,0,0,0.18)',
  },
  guardList: {
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    maxHeight: '320px',
    overflowY: 'auto',
    marginBottom: '18px',
  },
  guardRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '12px',
    padding: '14px',
    borderRadius: '18px',
    background: 'linear-gradient(180deg, rgba(15,23,42,0.9), rgba(18,28,48,0.9))',
    border: '1px solid rgba(59,130,246,0.1)',
    cursor: 'pointer',
    color: '#e2e8f0',
  },
  modalActions: {
    display: 'flex',
    justifyContent: 'flex-end',
    gap: '10px',
    flexWrap: 'wrap',
  },
  guardForm: {
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
  },
  patrolSummary: {
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: '12px',
    marginBottom: '16px',
  },
  darkMiniCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: '5px',
    background: 'linear-gradient(180deg, rgba(15,23,42,0.92), rgba(18,28,48,0.92))',
    border: '1px solid rgba(59,130,246,0.12)',
    borderRadius: '16px',
    padding: '12px',
  },
  darkMiniLabel: {
    fontSize: '11px',
    color: '#7dd3fc',
    textTransform: 'uppercase',
    letterSpacing: '0.08em',
    fontWeight: '800',
  },
  darkMiniValue: {
    fontSize: '15px',
    fontWeight: '800',
    color: '#f8fafc',
  },
  patrolMapWrapper: {
    overflow: 'hidden',
    borderRadius: '24px',
    border: '1px solid rgba(59,130,246,0.14)',
  },
  patrolMap: {
    height: '480px',
    width: '100%',
  },
  statusBadge: {
    fontSize: '12px',
    fontWeight: '800',
    padding: '8px 10px',
    borderRadius: '999px',
    whiteSpace: 'nowrap',
  },
  guardName: {
    fontSize: '16px',
    fontWeight: '800',
    color: '#f8fafc',
  },
  guardMetaInline: {
    fontSize: '13px',
    color: '#94a3b8',
    marginTop: '2px',
  },
  emptyText: {
    color: '#94a3b8',
    fontSize: '14px',
  },
  panicOverlay: {
    position: 'fixed',
    inset: 0,
    background: 'rgba(120, 0, 0, 0.45)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 5000,
    padding: '24px',
  },
  panicPopup: {
    width: '100%',
    maxWidth: '620px',
    background: 'linear-gradient(180deg, #b91c1c 0%, #991b1b 100%)',
    color: '#fff',
    borderRadius: '28px',
    border: '3px solid rgba(254,202,202,0.8)',
    boxShadow: '0 0 0 8px rgba(255,255,255,0.15), 0 24px 80px rgba(0,0,0,0.35)',
    overflow: 'hidden',
  },
  panicHeader: {
    background: 'linear-gradient(135deg, #7f1d1d, #991b1b)',
    padding: '18px 22px',
    fontSize: '24px',
    fontWeight: '900',
    letterSpacing: '0.05em',
    textAlign: 'center',
  },
  panicBody: {
    padding: '22px',
  },
  panicRow: {
    display: 'flex',
    justifyContent: 'space-between',
    gap: '12px',
    marginBottom: '10px',
    paddingBottom: '10px',
    borderBottom: '1px solid rgba(255,255,255,0.18)',
  },
  panicLabel: {
    fontSize: '13px',
    textTransform: 'uppercase',
    letterSpacing: '0.08em',
    fontWeight: '800',
    color: '#fee2e2',
  },
  panicValue: {
    fontSize: '15px',
    fontWeight: '800',
    textAlign: 'right',
  },
  panicMessageBox: {
    marginTop: '14px',
    background: 'rgba(255,255,255,0.12)',
    borderRadius: '16px',
    padding: '14px',
    fontSize: '15px',
    lineHeight: 1.55,
  },
  panicActions: {
    padding: '0 22px 22px 22px',
  },
  panicAckBtn: {
    width: '100%',
    border: 'none',
    borderRadius: '16px',
    padding: '16px 18px',
    background: '#ffffff',
    color: '#b91c1c',
    fontWeight: '900',
    fontSize: '16px',
    cursor: 'pointer',
  },
};

export default AdminDashboard;