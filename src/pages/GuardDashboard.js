import React, { useEffect, useMemo, useRef, useState } from 'react';
import { signOut } from 'firebase/auth';
import { useNavigate } from 'react-router-dom';
import { auth, db } from '../firebase';
import {
  addDoc,
  collection,
  doc,
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
} from 'firebase/firestore';

const LOGO_SRC = '/logo1.png';
const PATROL_MIN_MINUTES = 20;
const PATROL_MAX_MINUTES = 45;

const sortByCreatedAtDesc = (items) => {
  return [...items].sort((a, b) => {
    const getTime = (value) => {
      if (!value) return 0;
      if (typeof value === 'number') return value;
      if (value?.toDate) return value.toDate().getTime();
      if (value instanceof Date) return value.getTime();
      const parsed = new Date(value).getTime();
      return Number.isNaN(parsed) ? 0 : parsed;
    };

    return getTime(b.createdAt) - getTime(a.createdAt);
  });
};

const formatDateTime = (value) => {
  if (!value) return 'Just now';
  if (value?.toDate) return value.toDate().toLocaleString();
  if (value instanceof Date) return value.toLocaleString();
  const parsed = new Date(value);
  if (!Number.isNaN(parsed.getTime())) return parsed.toLocaleString();
  return 'Just now';
};

const getShiftWindow = (site) => {
  if (!site?.shiftStart || !site?.shiftEnd) {
    return { start: null, end: null };
  }

  const now = new Date();
  const [startHour, startMinute] = site.shiftStart.split(':').map(Number);
  const [endHour, endMinute] = site.shiftEnd.split(':').map(Number);

  const start = new Date(now);
  start.setHours(startHour || 0, startMinute || 0, 0, 0);

  const end = new Date(now);
  end.setHours(endHour || 0, endMinute || 0, 0, 0);

  if (end <= start) {
    end.setDate(end.getDate() + 1);
  }

  return { start, end };
};

export default function GuardDashboard() {
  const navigate = useNavigate();
  const currentUser = auth.currentUser;

  const [activeTab, setActiveTab] = useState('home');
  const [loading, setLoading] = useState(true);

  const [guardProfile, setGuardProfile] = useState(null);
  const [siteInfo, setSiteInfo] = useState(null);

  const [shiftActive, setShiftActive] = useState(false);
  const [patrolActive, setPatrolActive] = useState(false);

  const [activeShiftId, setActiveShiftId] = useState(null);
  const [activePatrolId, setActivePatrolId] = useState(null);

  const [nextPatrolAt, setNextPatrolAt] = useState(null);
  const [timerNow, setTimerNow] = useState(Date.now());
  const [shiftEndTime, setShiftEndTime] = useState(null);

  const [currentCoords, setCurrentCoords] = useState(null);
  const [patrolPath, setPatrolPath] = useState([]);

  const [profileForm, setProfileForm] = useState({
    phone: '',
    emergencyContactName: '',
    emergencyContactPhone: '',
    actionPassword: '',
  });

  const [messageText, setMessageText] = useState('');
  const [sentMessages, setSentMessages] = useState([]);
  const [adminMessages, setAdminMessages] = useState([]);

  const [panicLoading, setPanicLoading] = useState(false);
  const [messageLoading, setMessageLoading] = useState(false);

  const watchIdRef = useRef(null);
  const patrolStartMsRef = useRef(null);

  useEffect(() => {
    if (!currentUser) {
      navigate('/login', { replace: true });
      return;
    }

    const unsubscribers = [];

    const guardRef = doc(db, 'guards', currentUser.uid);

    const unsubGuard = onSnapshot(
      guardRef,
      async (snap) => {
        if (!snap.exists()) {
          setLoading(false);
          return;
        }

        const data = { id: snap.id, ...snap.data() };
        setGuardProfile(data);
        setShiftActive(Boolean(data.shiftActive));
        setPatrolActive(Boolean(data.patrolActive));
        setActiveShiftId(data.activeShiftId || null);
        setActivePatrolId(data.activePatrolId || null);

        if (data.nextPatrolAt?.toDate) {
          setNextPatrolAt(data.nextPatrolAt.toDate().getTime());
        } else if (typeof data.nextPatrolAt === 'number') {
          setNextPatrolAt(data.nextPatrolAt);
        } else {
          setNextPatrolAt(null);
        }

        setProfileForm({
          phone: data.phone || '',
          emergencyContactName: data.emergencyContactName || '',
          emergencyContactPhone: data.emergencyContactPhone || '',
          actionPassword: data.actionPassword || '',
        });

        if (data.currentSiteId) {
          try {
            const siteRef = doc(db, 'sites', data.currentSiteId);
            const siteSnap = await getDoc(siteRef);

            if (siteSnap.exists()) {
              const siteData = { id: siteSnap.id, ...siteSnap.data() };
              setSiteInfo(siteData);

              const parsedTimes = getShiftWindow(siteData);
              setShiftEndTime(parsedTimes.end ? parsedTimes.end.getTime() : null);
            } else {
              setSiteInfo(null);
              setShiftEndTime(null);
            }
          } catch (error) {
            console.error('Failed to fetch site info:', error);
            setSiteInfo(null);
            setShiftEndTime(null);
          }
        } else {
          setSiteInfo(null);
          setShiftEndTime(null);
        }

        setLoading(false);
      },
      (error) => {
        console.error('Guard profile listener error:', error);
        setLoading(false);
      }
    );

    unsubscribers.push(unsubGuard);

    const sentQuery = query(
      collection(db, 'messages'),
      where('guardId', '==', currentUser.uid)
    );

    const unsubSent = onSnapshot(
      sentQuery,
      (snap) => {
        const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        setSentMessages(sortByCreatedAtDesc(items));
      },
      (error) => {
        console.error('Messages listener error:', error);
      }
    );

    unsubscribers.push(unsubSent);

    const adminQuery = query(
      collection(db, 'admin_messages'),
      where('guardId', '==', currentUser.uid)
    );

    const unsubAdmin = onSnapshot(
      adminQuery,
      (snap) => {
        const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        setAdminMessages(sortByCreatedAtDesc(items));
      },
      (error) => {
        console.error('Admin messages listener error:', error);
      }
    );

    unsubscribers.push(unsubAdmin);

    return () => {
      unsubscribers.forEach((unsubscribe) => unsubscribe && unsubscribe());
      stopGpsTracking();
    };
  }, [currentUser, navigate]);

  useEffect(() => {
    const interval = setInterval(() => {
      setTimerNow(Date.now());
    }, 1000);

    return () => clearInterval(interval);
  }, []);

  const shiftCountdownText = useMemo(() => {
    if (!shiftActive) return 'Shift not started';
    if (!shiftEndTime) return 'Shift running';

    const diff = shiftEndTime - timerNow;
    if (diff <= 0) return 'Shift time ended';

    const hours = Math.floor(diff / 3600000);
    const mins = Math.floor((diff % 3600000) / 60000);
    const secs = Math.floor((diff % 60000) / 1000);

    if (hours > 0) return `${hours}h ${mins}m ${secs}s left`;
    return `${mins}m ${secs}s left`;
  }, [shiftActive, shiftEndTime, timerNow]);

  const patrolCountdownText = useMemo(() => {
    if (patrolActive) return 'Patrolling';
    if (!shiftActive || !nextPatrolAt) return 'No patrol scheduled';

    const diff = nextPatrolAt - timerNow;
    if (diff <= 0) return 'Patrol due now';

    const mins = Math.floor(diff / 60000);
    const secs = Math.floor((diff % 60000) / 1000);
    return `${mins}m ${secs}s`;
  }, [patrolActive, shiftActive, nextPatrolAt, timerNow]);

  const getRandomPatrolDelayMs = () => {
    const min = PATROL_MIN_MINUTES * 60 * 1000;
    const max = PATROL_MAX_MINUTES * 60 * 1000;
    return Math.floor(Math.random() * (max - min + 1)) + min;
  };

  const scheduleNextPatrol = async () => {
    if (!currentUser) return;

    const nextTime = Date.now() + getRandomPatrolDelayMs();
    setNextPatrolAt(nextTime);

    await updateDoc(doc(db, 'guards', currentUser.uid), {
      nextPatrolAt: nextTime,
    });
  };

  const verifyActionPassword = (actionLabel) => {
    if (!guardProfile?.actionPassword) {
      alert('Please set your action password in Profile first.');
      return false;
    }

    const entered = window.prompt(`Enter your action password to ${actionLabel}:`);
    if (!entered) {
      alert('Action cancelled.');
      return false;
    }

    if (entered !== guardProfile.actionPassword) {
      alert('Incorrect action password.');
      return false;
    }

    return true;
  };

  const requestInitialGpsPermission = async () => {
    if (!navigator.geolocation) {
      alert('This device does not support GPS location.');
      return false;
    }

    const consent = window.confirm(
      'Starting patrol will enable GPS tracking until the patrol ends. Do you agree?'
    );

    if (!consent) {
      alert('Patrol cannot start without GPS consent.');
      return false;
    }

    try {
      const position = await new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: true,
          timeout: 15000,
          maximumAge: 0,
        });
      });

      setCurrentCoords({
        lat: position.coords.latitude,
        lng: position.coords.longitude,
      });

      return true;
    } catch (error) {
      console.error('GPS permission error:', error);
      alert('Location permission is required to start patrol.');
      return false;
    }
  };

  const startGpsTracking = () => {
    if (!navigator.geolocation) return;

    stopGpsTracking();
    setPatrolPath([]);

    watchIdRef.current = navigator.geolocation.watchPosition(
      (position) => {
        const point = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          recordedAt: new Date().toISOString(),
        };

        setCurrentCoords({
          lat: point.lat,
          lng: point.lng,
        });

        setPatrolPath((prev) => [...prev, point]);
      },
      (error) => {
        console.error('GPS tracking error:', error);
      },
      {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 0,
      }
    );
  };

  const stopGpsTracking = () => {
    if (watchIdRef.current !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
  };

  const handleSaveProfile = async () => {
    if (!currentUser) return;

    if (!profileForm.actionPassword.trim()) {
      alert('Please enter an action password.');
      return;
    }

    try {
      await updateDoc(doc(db, 'guards', currentUser.uid), {
        phone: profileForm.phone,
        emergencyContactName: profileForm.emergencyContactName,
        emergencyContactPhone: profileForm.emergencyContactPhone,
        actionPassword: profileForm.actionPassword,
      });

      alert('Profile updated successfully.');
    } catch (error) {
      console.error('Save profile error:', error);
      alert('Failed to save profile.');
    }
  };

  const handleStartShift = async () => {
    if (!currentUser) {
      alert('No logged in user found.');
      return;
    }

    if (!guardProfile) {
      alert('Guard profile not found.');
      return;
    }

    if (!guardProfile.currentSiteId) {
      alert('You have not been assigned to a site yet.');
      return;
    }

    const passwordOk = verifyActionPassword('start your shift');
    if (!passwordOk) return;

    try {
      const shiftRef = await addDoc(collection(db, 'shifts'), {
        guardId: currentUser.uid,
        guardName: guardProfile.name || currentUser.email || 'Guard',
        siteId: guardProfile.currentSiteId,
        siteName: guardProfile.currentSiteName || '',
        startedAt: serverTimestamp(),
        endedAt: null,
        status: 'active',
      });

      await updateDoc(doc(db, 'guards', currentUser.uid), {
        shiftActive: true,
        activeShiftId: shiftRef.id,
        status: 'on_duty',
      });

      setShiftActive(true);
      setActiveShiftId(shiftRef.id);

      if (siteInfo) {
        const parsedTimes = getShiftWindow(siteInfo);
        setShiftEndTime(parsedTimes.end ? parsedTimes.end.getTime() : null);
      }

      await scheduleNextPatrol();
      alert('Shift started.');
    } catch (error) {
      console.error('Start shift error:', error);
      alert(`Failed to start shift: ${error.message}`);
    }
  };

  const handleEndShift = async () => {
    if (!currentUser) {
      alert('No logged in user found.');
      return;
    }

    if (!guardProfile) {
      alert('Guard profile not found.');
      return;
    }

    if (patrolActive) {
      alert('Please end patrol first.');
      return;
    }

    const passwordOk = verifyActionPassword('end your shift');
    if (!passwordOk) return;

    try {
      if (activeShiftId) {
        await updateDoc(doc(db, 'shifts', activeShiftId), {
          endedAt: serverTimestamp(),
          status: 'completed',
        });
      }

      await updateDoc(doc(db, 'guards', currentUser.uid), {
        shiftActive: false,
        activeShiftId: null,
        nextPatrolAt: null,
        patrolActive: false,
        activePatrolId: null,
        status: guardProfile.currentSiteId ? 'on_duty' : 'off_duty',
      });

      setShiftActive(false);
      setActiveShiftId(null);
      setNextPatrolAt(null);
      setShiftEndTime(null);

      alert('Shift ended successfully.');
    } catch (error) {
      console.error('End shift error:', error);
      alert(`Failed to end shift: ${error.message}`);
    }
  };

  const handleToggleShift = async () => {
    if (shiftActive) {
      await handleEndShift();
    } else {
      await handleStartShift();
    }
  };

  const handleStartPatrol = async () => {
    if (!currentUser) {
      alert('No logged in user found.');
      return;
    }

    if (!guardProfile) {
      alert('Guard profile not found.');
      return;
    }

    if (!shiftActive) {
      alert('Start your shift first.');
      return;
    }

    if (!guardProfile.currentSiteId) {
      alert('No site assignment found.');
      return;
    }

    const passwordOk = verifyActionPassword('start patrol');
    if (!passwordOk) return;

    const gpsOk = await requestInitialGpsPermission();
    if (!gpsOk) return;

    try {
      patrolStartMsRef.current = Date.now();

      const patrolRef = await addDoc(collection(db, 'patrols'), {
        guardId: currentUser.uid,
        guardName: guardProfile.name || currentUser.email || 'Guard',
        siteId: guardProfile.currentSiteId,
        siteName: guardProfile.currentSiteName || '',
        startedAt: serverTimestamp(),
        endedAt: null,
        durationMinutes: null,
        status: 'active',
        path: [],
      });

      await updateDoc(doc(db, 'guards', currentUser.uid), {
        patrolActive: true,
        activePatrolId: patrolRef.id,
      });

      setPatrolActive(true);
      setActivePatrolId(patrolRef.id);
      startGpsTracking();

      alert('Patrol started. GPS tracking is now active.');
    } catch (error) {
      console.error('Start patrol error:', error);
      alert(`Failed to start patrol: ${error.message}`);
    }
  };

  const handleEndPatrol = async () => {
    if (!currentUser) {
      alert('No logged in user found.');
      return;
    }

    if (!activePatrolId) {
      alert('No active patrol found.');
      return;
    }

    const passwordOk = verifyActionPassword('end patrol');
    if (!passwordOk) return;

    try {
      stopGpsTracking();

      const durationMs = patrolStartMsRef.current
        ? Date.now() - patrolStartMsRef.current
        : 0;

      const durationMinutes = Math.max(1, Math.round(durationMs / 60000));

      await updateDoc(doc(db, 'patrols', activePatrolId), {
        endedAt: serverTimestamp(),
        durationMinutes,
        status: 'completed',
        path: patrolPath,
      });

      await updateDoc(doc(db, 'guards', currentUser.uid), {
        patrolActive: false,
        activePatrolId: null,
      });

      setPatrolActive(false);
      setActivePatrolId(null);
      setPatrolPath([]);
      patrolStartMsRef.current = null;

      await scheduleNextPatrol();
      alert('Patrol ended successfully.');
    } catch (error) {
      console.error('End patrol error:', error);
      alert(`Failed to end patrol: ${error.message}`);
    }
  };

  const handleTogglePatrol = async () => {
    if (patrolActive) {
      await handleEndPatrol();
    } else {
      await handleStartPatrol();
    }
  };

  const handleSendMessage = async () => {
    if (!currentUser || !messageText.trim()) return;

    setMessageLoading(true);

    try {
      await addDoc(collection(db, 'messages'), {
        guardId: currentUser.uid,
        guardName: guardProfile?.name || currentUser.email || 'Guard',
        siteId: guardProfile?.currentSiteId || '',
        siteName: guardProfile?.currentSiteName || '',
        text: messageText.trim(),
        senderRole: 'guard',
        status: 'sent',
        createdAt: serverTimestamp(),
      });

      setMessageText('');
      alert('Message sent to admin.');
    } catch (error) {
      console.error('Send message error:', error);
      alert('Failed to send message.');
    } finally {
      setMessageLoading(false);
    }
  };

  const handlePanic = async () => {
    if (!currentUser || !guardProfile) return;

    const confirmed = window.confirm(
      'Send emergency panic alert to admin now?'
    );
    if (!confirmed) return;

    setPanicLoading(true);

    try {
      await addDoc(collection(db, 'panic_alerts'), {
        guardId: currentUser.uid,
        guardName: guardProfile.name || currentUser.email || 'Guard',
        siteId: guardProfile.currentSiteId || '',
        siteName: guardProfile.currentSiteName || '',
        coords: currentCoords || null,
        message: 'Emergency panic alert triggered by guard.',
        status: 'open',
        createdAt: serverTimestamp(),
      });

      alert('Emergency alert sent.');
    } catch (error) {
      console.error('Panic alert error:', error);
      alert('Failed to send panic alert.');
    } finally {
      setPanicLoading(false);
    }
  };

  const handleLogout = async () => {
    try {
      stopGpsTracking();
      await signOut(auth);
      navigate('/login', { replace: true });
    } catch (error) {
      console.error('Logout error:', error);
      alert('Failed to log out.');
    }
  };

  const renderHome = () => (
    <>
      <section className="heroCard">
        <div className="heroTop">
          <div>
            <div className="heroBadge">Mobile guard workspace</div>
            <h2 className="heroTitle">
              {shiftActive ? 'Your shift is active' : 'Ready to begin'}
            </h2>
            <p className="heroText">
              Start your shift, manage patrols, stay connected to admin, and react quickly in emergencies.
            </p>
          </div>
        </div>

        <div className="homeStats">
          <div className="metricCard">
            <div className="metricLabel">Shift Timer</div>
            <div className="metricValue">{shiftCountdownText}</div>
          </div>

          <div className="metricCard">
            <div className="metricLabel">Patrol</div>
            <div className="metricValue">{patrolActive ? 'Patrolling' : 'Idle'}</div>
          </div>

          <div className="metricCard">
            <div className="metricLabel">Next Patrol</div>
            <div className="metricValue">{patrolCountdownText}</div>
          </div>
        </div>

        <div className="heroActions">
          <button className="primaryBtn largeBtn" onClick={handleToggleShift}>
            {shiftActive ? 'End Shift' : 'Start Shift'}
          </button>

          <button
            className="secondaryBtn largeBtn"
            onClick={handleTogglePatrol}
            disabled={!shiftActive}
          >
            {patrolActive ? 'End Patrol' : 'Start Patrol'}
          </button>
        </div>
      </section>

      <section className="sectionCard">
        <div className="sectionHeader">
          <h3>Assignment</h3>
        </div>

        <div className="infoGrid">
          <div className="infoTile">
            <span>Site</span>
            <strong>{guardProfile?.currentSiteName || 'Unassigned'}</strong>
          </div>
          <div className="infoTile">
            <span>Status</span>
            <strong>{guardProfile?.status || 'off_duty'}</strong>
          </div>
          <div className="infoTile">
            <span>Shift Hours</span>
            <strong>
              {siteInfo?.shiftStart || '--:--'} - {siteInfo?.shiftEnd || '--:--'}
            </strong>
          </div>
          <div className="infoTile">
            <span>Patrols / Shift</span>
            <strong>{siteInfo?.patrolsPerShift || 0}</strong>
          </div>
        </div>
      </section>

      <section className="sectionCard">
        <div className="sectionHeader">
          <h3>Admin Messages</h3>
        </div>

        {adminMessages.length === 0 ? (
          <div className="emptyState">No messages from admin yet.</div>
        ) : (
          <div className="stackList">
            {adminMessages.map((message) => (
              <div key={message.id} className="messageCard">
                <div className="messageText">{message.text}</div>
                <div className="messageMeta">{formatDateTime(message.createdAt)}</div>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );

  const renderPatrol = () => (
    <>
      <section className="sectionCard">
        <div className="sectionHeader">
          <h3>Patrol Status</h3>
        </div>

        <div className="infoGrid">
          <div className="infoTile">
            <span>Patrol</span>
            <strong>{patrolActive ? 'Patrolling' : 'Idle'}</strong>
          </div>
          <div className="infoTile">
            <span>Next Patrol</span>
            <strong>{patrolCountdownText}</strong>
          </div>
          <div className="infoTile">
            <span>Tracked Points</span>
            <strong>{patrolPath.length}</strong>
          </div>
          <div className="infoTile">
            <span>Current Location</span>
            <strong>
              {currentCoords
                ? `${currentCoords.lat.toFixed(5)}, ${currentCoords.lng.toFixed(5)}`
                : 'Unavailable'}
            </strong>
          </div>
        </div>
      </section>

      <section className="sectionCard">
        <div className="sectionHeader">
          <h3>Patrol Action</h3>
        </div>

        <div className="stackList">
          <button
            className="primaryBtn largeBtn"
            onClick={handleTogglePatrol}
            disabled={!shiftActive}
          >
            {patrolActive ? 'Patrolling - Tap to End' : 'Start Patrol'}
          </button>

          <div className="helperText">
            Patrol start requires GPS consent. Your movement route is recorded until patrol ends.
          </div>
        </div>
      </section>
    </>
  );

  const renderMessages = () => (
    <>
      <section className="sectionCard">
        <div className="sectionHeader">
          <h3>Send Message to Admin</h3>
        </div>

        <textarea
          className="input textarea"
          rows={5}
          placeholder="Type your message..."
          value={messageText}
          onChange={(e) => setMessageText(e.target.value)}
        />

        <button
          className="primaryBtn largeBtn"
          onClick={handleSendMessage}
          disabled={messageLoading || !messageText.trim()}
        >
          {messageLoading ? 'Sending...' : 'Send Message'}
        </button>
      </section>

      <section className="sectionCard">
        <div className="sectionHeader">
          <h3>Sent Messages</h3>
        </div>

        {sentMessages.length === 0 ? (
          <div className="emptyState">No messages sent yet.</div>
        ) : (
          <div className="stackList">
            {sentMessages.map((message) => (
              <div key={message.id} className="messageCard">
                <div className="messageText">{message.text}</div>
                <div className="messageMeta">{formatDateTime(message.createdAt)}</div>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );

  const renderProfile = () => (
    <>
      <section className="sectionCard">
        <div className="sectionHeader">
          <h3>Profile</h3>
        </div>

        <div className="profileBlock">
          <div className="profileRow">
            <span>Name</span>
            <strong>{guardProfile?.name || 'N/A'}</strong>
          </div>
          <div className="profileRow">
            <span>Email</span>
            <strong>{guardProfile?.email || currentUser?.email || 'N/A'}</strong>
          </div>
        </div>
      </section>

      <section className="sectionCard">
        <div className="sectionHeader">
          <h3>Contact Details</h3>
        </div>

        <div className="stackList">
          <input
            className="input"
            placeholder="Phone number"
            value={profileForm.phone}
            onChange={(e) =>
              setProfileForm((prev) => ({
                ...prev,
                phone: e.target.value.replace(/\D/g, ''),
              }))
            }
          />

          <input
            className="input"
            placeholder="Emergency contact name"
            value={profileForm.emergencyContactName}
            onChange={(e) =>
              setProfileForm((prev) => ({
                ...prev,
                emergencyContactName: e.target.value,
              }))
            }
          />

          <input
            className="input"
            placeholder="Emergency contact phone"
            value={profileForm.emergencyContactPhone}
            onChange={(e) =>
              setProfileForm((prev) => ({
                ...prev,
                emergencyContactPhone: e.target.value.replace(/\D/g, ''),
              }))
            }
          />

          <input
            className="input"
            type="password"
            placeholder="Action password"
            value={profileForm.actionPassword}
            onChange={(e) =>
              setProfileForm((prev) => ({
                ...prev,
                actionPassword: e.target.value,
              }))
            }
          />

          <button className="primaryBtn largeBtn" onClick={handleSaveProfile}>
            Save Profile
          </button>

          <div className="helperText">
            Your action password is used to confirm shift and patrol actions.
          </div>
        </div>
      </section>
    </>
  );

  const renderPanic = () => (
    <section className="panicSection">
      <div className="panicInner">
        <div className="panicLabel">Emergency Only</div>
        <h3 className="panicTitle">Panic Alert</h3>
        <p className="panicText">
          Use only for a real emergency. This sends an urgent alert to admin with your site and latest available location.
        </p>

        <button
          className="panicButton"
          onClick={handlePanic}
          disabled={panicLoading}
        >
          {panicLoading ? 'Sending Alert...' : 'PANIC ALERT'}
        </button>
      </div>
    </section>
  );

  if (loading) {
    return (
      <div style={styles.page}>
        <style>{`
          .loadingScreen {
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            background: #000000;
          }

          .loadingLogo {
            width: 120px;
            height: 120px;
            object-fit: contain;
            animation: pulseLogo 1.6s ease-in-out infinite;
          }

          @keyframes pulseLogo {
            0% { opacity: 0.55; transform: scale(0.96); }
            50% { opacity: 1; transform: scale(1); }
            100% { opacity: 0.55; transform: scale(0.96); }
          }
        `}</style>

        <div className="loadingScreen">
          <img src={LOGO_SRC} alt="OneGuard logo" className="loadingLogo" />
        </div>
      </div>
    );
  }

  return (
    <div style={styles.page}>
      <style>{`
        * {
          box-sizing: border-box;
        }

        body {
          background: #000000;
        }

        .phoneApp {
          max-width: 520px;
          margin: 0 auto;
          padding-bottom: 110px;
        }

        .topAppBar {
          position: sticky;
          top: 0;
          z-index: 40;
          padding-top: 8px;
          margin-bottom: 16px;
        }

        .topBarCard {
          background: rgba(16,16,16,0.88);
          backdrop-filter: blur(24px);
          -webkit-backdrop-filter: blur(24px);
          border: 1px solid rgba(255,255,255,0.08);
          box-shadow: 0 18px 40px rgba(0,0,0,0.35);
          border-radius: 24px;
          padding: 14px;
        }

        .brandRow {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
        }

        .brandLeft {
          display: flex;
          align-items: center;
          gap: 12px;
          min-width: 0;
        }

        .logoWrap {
          width: 54px;
          height: 54px;
          display: flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
        }

        .logoWrap img {
          width: 100%;
          height: 100%;
          object-fit: contain;
        }

        .brandText {
          min-width: 0;
        }

        .miniOverline {
          font-size: 10px;
          text-transform: uppercase;
          letter-spacing: .12em;
          font-weight: 800;
          color: #8a8a8a;
          margin-bottom: 3px;
        }

        .appTitle {
          margin: 0;
          font-size: 20px;
          line-height: 1.05;
          font-weight: 800;
          letter-spacing: -.04em;
          color: #ffffff;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .logoutBtn {
          border: 1px solid rgba(255,255,255,0.08);
          border-radius: 999px;
          padding: 10px 12px;
          background: linear-gradient(135deg, #111111, #1b1b1b);
          color: #ffffff;
          font-weight: 800;
          font-size: 12px;
          cursor: pointer;
          box-shadow: 0 10px 20px rgba(0,0,0,0.3);
          flex-shrink: 0;
        }

        .heroBadge {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          background: rgba(255,255,255,0.06);
          border: 1px solid rgba(255,255,255,0.08);
          color: #7dd3fc;
          font-size: 11px;
          font-weight: 800;
          padding: 8px 10px;
          border-radius: 999px;
          margin-bottom: 14px;
        }

        .heroCard {
          background: linear-gradient(135deg, #0b0b0b 0%, #111827 55%, #0f172a 100%);
          border: 1px solid rgba(255,255,255,0.08);
          border-radius: 28px;
          padding: 20px;
          color: white;
          box-shadow: 0 20px 38px rgba(0,0,0,0.35);
          margin-bottom: 16px;
        }

        .heroTitle {
          margin: 0 0 8px 0;
          font-size: 26px;
          line-height: 1.05;
          font-weight: 800;
          letter-spacing: -.04em;
        }

        .heroText {
          margin: 0 0 16px 0;
          font-size: 14px;
          line-height: 1.6;
          color: rgba(255,255,255,0.78);
        }

        .homeStats {
          display: grid;
          grid-template-columns: 1fr;
          gap: 10px;
          margin-bottom: 16px;
        }

        .metricCard {
          background: rgba(255,255,255,0.06);
          border: 1px solid rgba(255,255,255,0.08);
          border-radius: 18px;
          padding: 12px;
        }

        .metricLabel {
          font-size: 10px;
          text-transform: uppercase;
          letter-spacing: .08em;
          font-weight: 800;
          color: #8a8a8a;
          margin-bottom: 6px;
        }

        .metricValue {
          font-size: 15px;
          font-weight: 800;
          color: #ffffff;
          word-break: break-word;
        }

        .heroActions {
          display: grid;
          grid-template-columns: 1fr;
          gap: 10px;
        }

        .sectionCard {
          background: rgba(16,16,16,0.88);
          backdrop-filter: blur(22px);
          -webkit-backdrop-filter: blur(22px);
          border: 1px solid rgba(255,255,255,0.08);
          box-shadow: 0 18px 44px rgba(0,0,0,0.28);
          border-radius: 24px;
          padding: 16px;
          margin-bottom: 14px;
        }

        .sectionHeader {
          display: flex;
          align-items: center;
          justify-content: space-between;
          margin-bottom: 14px;
        }

        .sectionHeader h3 {
          margin: 0;
          font-size: 18px;
          font-weight: 800;
          letter-spacing: -.03em;
          color: #ffffff;
        }

        .infoGrid {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 10px;
        }

        .infoTile {
          background: linear-gradient(180deg, rgba(255,255,255,0.04), rgba(255,255,255,0.03));
          border: 1px solid rgba(255,255,255,0.08);
          border-radius: 18px;
          padding: 12px;
          min-width: 0;
        }

        .infoTile span {
          display: block;
          font-size: 10px;
          text-transform: uppercase;
          letter-spacing: .08em;
          font-weight: 800;
          color: #8a8a8a;
          margin-bottom: 6px;
        }

        .infoTile strong {
          display: block;
          font-size: 14px;
          font-weight: 800;
          color: #ffffff;
          word-break: break-word;
        }

        .stackList {
          display: flex;
          flex-direction: column;
          gap: 12px;
        }

        .input,
        .textarea {
          width: 100%;
          border-radius: 16px;
          border: 1px solid rgba(255,255,255,0.08);
          background: linear-gradient(180deg, #111111, #161616);
          padding: 14px;
          font-size: 14px;
          color: #ffffff;
          outline: none;
          box-shadow: inset 0 1px 0 rgba(255,255,255,0.03);
        }

        .input::placeholder,
        .textarea::placeholder {
          color: #7a7a7a;
        }

        .input:focus,
        .textarea:focus {
          border-color: rgba(59,130,246,0.4);
          box-shadow: 0 0 0 4px rgba(59,130,246,0.10);
        }

        .textarea {
          min-height: 130px;
          resize: vertical;
        }

        .primaryBtn,
        .secondaryBtn,
        .panicButton {
          border: none;
          cursor: pointer;
          font-weight: 800;
          transition: transform .18s ease, box-shadow .22s ease, filter .22s ease;
        }

        .primaryBtn:hover,
        .secondaryBtn:hover,
        .panicButton:hover {
          transform: translateY(-1px);
        }

        .primaryBtn {
          border-radius: 18px;
          padding: 15px 16px;
          color: #fff;
          background: linear-gradient(135deg, #1d4ed8 0%, #2563eb 52%, #06b6d4 100%);
          box-shadow: 0 16px 30px rgba(29,78,216,0.22);
        }

        .secondaryBtn {
          border-radius: 18px;
          padding: 15px 16px;
          color: #ffffff;
          background: linear-gradient(135deg, #171717, #1f1f1f);
          border: 1px solid rgba(255,255,255,0.08);
          box-shadow: 0 10px 20px rgba(0,0,0,0.22);
        }

        .largeBtn {
          font-size: 15px;
        }

        .helperText {
          font-size: 13px;
          line-height: 1.55;
          color: #8a8a8a;
        }

        .messageCard {
          background: linear-gradient(180deg, rgba(255,255,255,0.04), rgba(255,255,255,0.03));
          border: 1px solid rgba(255,255,255,0.08);
          border-radius: 18px;
          padding: 14px;
          box-shadow: 0 10px 24px rgba(0,0,0,0.18);
        }

        .messageText {
          font-size: 14px;
          line-height: 1.55;
          color: #f1f5f9;
          margin-bottom: 8px;
        }

        .messageMeta {
          font-size: 12px;
          color: #8a8a8a;
        }

        .emptyState {
          color: #8a8a8a;
          font-size: 14px;
          font-weight: 700;
        }

        .profileBlock {
          display: flex;
          flex-direction: column;
          gap: 10px;
        }

        .profileRow {
          display: flex;
          justify-content: space-between;
          gap: 12px;
          padding: 12px 0;
          border-bottom: 1px solid rgba(255,255,255,0.08);
        }

        .profileRow span {
          font-size: 12px;
          color: #8a8a8a;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: .08em;
        }

        .profileRow strong {
          font-size: 14px;
          color: #ffffff;
          font-weight: 800;
          text-align: right;
          max-width: 58%;
          word-break: break-word;
        }

        .panicSection {
          margin-bottom: 14px;
        }

        .panicInner {
          background: linear-gradient(180deg, #991b1b 0%, #7f1d1d 100%);
          color: white;
          border-radius: 28px;
          padding: 20px;
          box-shadow: 0 20px 40px rgba(127,29,29,0.28);
          border: 1px solid rgba(255,255,255,0.08);
        }

        .panicLabel {
          display: inline-flex;
          padding: 8px 10px;
          border-radius: 999px;
          background: rgba(255,255,255,0.14);
          font-size: 11px;
          font-weight: 800;
          letter-spacing: .08em;
          text-transform: uppercase;
          margin-bottom: 12px;
        }

        .panicTitle {
          margin: 0 0 8px 0;
          font-size: 24px;
          font-weight: 900;
          letter-spacing: -.03em;
        }

        .panicText {
          font-size: 14px;
          line-height: 1.6;
          color: rgba(255,255,255,0.9);
          margin-bottom: 16px;
        }

        .panicButton {
          width: 100%;
          border-radius: 18px;
          padding: 16px 18px;
          background: #ffffff;
          color: #b91c1c;
          font-size: 16px;
          box-shadow: 0 14px 26px rgba(0,0,0,0.18);
        }

        .bottomNav {
          position: fixed;
          left: 50%;
          transform: translateX(-50%);
          bottom: 14px;
          width: min(520px, calc(100vw - 24px));
          background: rgba(16,16,16,0.94);
          backdrop-filter: blur(24px);
          -webkit-backdrop-filter: blur(24px);
          border: 1px solid rgba(255,255,255,0.08);
          box-shadow: 0 18px 40px rgba(0,0,0,0.35);
          border-radius: 22px;
          padding: 8px;
          display: grid;
          grid-template-columns: repeat(5, 1fr);
          gap: 8px;
          z-index: 60;
        }

        .navItem {
          border: none;
          background: transparent;
          border-radius: 16px;
          padding: 10px 8px;
          font-size: 11px;
          font-weight: 800;
          color: #8a8a8a;
          cursor: pointer;
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 6px;
          transition: background .18s ease, color .18s ease, transform .18s ease;
        }

        .navItem:hover {
          transform: translateY(-1px);
        }

        .navItem.active {
          background: linear-gradient(135deg, #1d4ed8 0%, #2563eb 55%, #06b6d4 100%);
          color: white;
          box-shadow: 0 12px 24px rgba(29,78,216,0.22);
        }

        .navDot {
          width: 7px;
          height: 7px;
          border-radius: 999px;
          background: currentColor;
          opacity: .8;
        }

        @media (min-width: 700px) {
          .phoneApp {
            max-width: 900px;
          }

          .heroActions {
            grid-template-columns: 1fr 1fr;
          }

          .homeStats {
            grid-template-columns: repeat(3, 1fr);
          }

          .bottomNav {
            width: 560px;
          }
        }
      `}</style>

      <div className="phoneApp">
        <div className="topAppBar">
          <div className="topBarCard">
            <div className="brandRow">
              <div className="brandLeft">
                <div className="logoWrap">
                  <img src={LOGO_SRC} alt="OneGuard logo" />
                </div>

                <div className="brandText">
                  <div className="miniOverline">Guard Operations</div>
                  <h1 className="appTitle">
                    {guardProfile?.name ? `Hello, ${guardProfile.name}` : 'Guard Dashboard'}
                  </h1>
                </div>
              </div>

              <button className="logoutBtn" onClick={handleLogout}>
                Log Out
              </button>
            </div>
          </div>
        </div>

        {activeTab === 'home' && renderHome()}
        {activeTab === 'patrol' && renderPatrol()}
        {activeTab === 'messages' && renderMessages()}
        {activeTab === 'profile' && renderProfile()}
        {activeTab === 'panic' && renderPanic()}
      </div>

      <nav className="bottomNav">
        {[
          { key: 'home', label: 'Home' },
          { key: 'patrol', label: 'Patrol' },
          { key: 'messages', label: 'Messages' },
          { key: 'profile', label: 'Profile' },
          { key: 'panic', label: 'Panic' },
        ].map((tab) => (
          <button
            key={tab.key}
            className={`navItem ${activeTab === tab.key ? 'active' : ''}`}
            onClick={() => setActiveTab(tab.key)}
          >
            <span className="navDot" />
            <span>{tab.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}

const styles = {
  page: {
    minHeight: '100vh',
    background: '#000000',
    fontFamily:
      '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "Segoe UI", sans-serif',
    padding: '12px',
    color: '#ffffff',
  },
  loadingWrap: {
    minHeight: '100vh',
    display: 'flex',
    justifyContent: 'center',
    alignItems: 'center',
  },
  loadingCard: {
    display: 'none',
  },
};