import React, { useState, useEffect, useLayoutEffect, useRef } from "react";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  streamChat,
  getSession,
  createSession,
  streamStandardMessage,
  deleteLastTurn,
  getMe,
  presignAttachment,
  uploadFileToSignedUrl,
  completeAttachment,
  deleteAttachment,
} from "../api/client";
import type { ConsultationPhaseEvent, RoleInfo } from "../api/client";
import type { AttachmentItem } from "../types/meeting";
import { isVisibleExpert } from "../utils/roleVisibility";
import MeetingCanvas from "../components/MeetingCanvas";
import AuthModal from "../components/AuthModal";
import Popover from "../components/Popover";
import Sidebar from "../components/Sidebar";
import TutorialModal from "../components/TutorialModal";
import { LocalizedBrand } from "../components/LocalizedBrand";
import { VoiceRecorder } from "../components/VoiceRecorder";
import { ComposerPlusMenu } from "../components/ComposerPlusMenu";
import SummaryAudioPlayer from "../components/SummaryAudioPlayer";
import { useAuthStore } from "../store/authStore";
import { useSessionStore, deriveSessionTitle } from "../store/sessionStore";
import { TEMPLATES } from "../types/meeting";
import { useTranslation } from "../i18n";
import UiIcon from "../components/UiIcon";

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  is_agentic?: boolean;
  meeting_id?: string;
  meeting?: any;
  thinking?: string;
  attachment_context_id?: string;
  attachments?: AttachmentItem[];
  web_evidence?: any;
  web_search_mode?: string;
}

interface ActiveMeetingData {
  id?: string;
  template: string;
  decisionTitle: string;
  report?: any;
  streams?: Record<string, { status: "idle" | "thinking" | "done" | "waiting" | "error" | "cancelled"; thinking: string; text: string }>;
  rolesInfo?: RoleInfo[];
  phaseEvents?: ConsultationPhaseEvent[];
  consultationError?: string;
  consultationComplete?: boolean;
  consultationCancelled?: boolean;
  evidence?: any;
  webEvidence?: any;
}

export default function Dashboard({ requireSignIn = false }: { requireSignIn?: boolean }) {
  const token = useAuthStore((state) => state.token);
  const setUser = useAuthStore((state) => state.setUser);
  const fetchSessions = useSessionStore((state) => state.fetchSessions);
  const addSession = useSessionStore((state) => state.addSession);
  const sessions = useSessionStore((state) => state.sessions);
  const updateSessionTitle = useSessionStore((state) => state.updateSessionTitle);
  const { sessionId: routeSessionId } = useParams<{ sessionId?: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const abortControllerRef = useRef<AbortController | null>(null);
  const { t, isRTL } = useTranslation();
  
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(requireSignIn);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [selectedTemplate, setSelectedTemplate] = useState("AUTO");
  const [webSearchMode, setWebSearchMode] = useState<"auto" | "on" | "off">("auto");
  const [isResearching, setIsResearching] = useState(false);
  
  const [isProcessing, setIsProcessing] = useState(false);
  const [activeSessionId, setActiveSessionId] = useState<string | undefined>(routeSessionId);
  const [isSidebarOpen, setIsSidebarOpen] = useState(() => window.matchMedia("(min-width: 1024px)").matches);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    const desktopQuery = window.matchMedia("(min-width: 1024px)");
    const handleViewportChange = (event: MediaQueryListEvent) => {
      setIsSidebarOpen(event.matches);
    };

    desktopQuery.addEventListener("change", handleViewportChange);
    return () => desktopQuery.removeEventListener("change", handleViewportChange);
  }, []);
  
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editInput, setEditInput] = useState("");
  const [thinkingExpandedId, setThinkingExpandedId] = useState<string | null>(null);

  useEffect(() => {
    if (routeSessionId) {
      if (token) {
        if (activeSessionId !== routeSessionId) {
          loadSession(routeSessionId);
        }
      } else {
        navigate("/signin", { replace: true, state: { returnTo: location.pathname } });
      }
    } else if (activeSessionId && !routeSessionId) {
      setActiveSessionId(undefined);
      setMessages([]);
    }
  }, [routeSessionId, token, location.pathname]);

  const handleCopy = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };
  
  const [isTutorialOpen, setIsTutorialOpen] = useState(false);
  const [areExamplePromptsOpen, setAreExamplePromptsOpen] = useState(false);
  const examplePromptListRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!areExamplePromptsOpen) return;
    const frame = requestAnimationFrame(() => {
      examplePromptListRef.current?.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
        block: "nearest",
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [areExamplePromptsOpen]);

  const [isConveneBoardSelected, setIsConveneBoardSelected] = useState(false);
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const templateButtonRef = useRef<HTMLButtonElement>(null);

  const [isCanvasOpen, setIsCanvasOpen] = useState(false);
  const [activeMeetingData, setActiveMeetingData] = useState<ActiveMeetingData | null>(null);

  const endOfChatRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const isStartingMashwaraRef = useRef(false);
  const authSuccessRedirectRef = useRef<string | null>(null);

  const [attachmentContextId, setAttachmentContextId] = useState<string | null>(null);
  const [attachedFiles, setAttachedFiles] = useState<AttachmentItem[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isVoiceActive, setIsVoiceActive] = useState(false);

  useEffect(() => {
    if (requireSignIn) setIsAuthModalOpen(true);
  }, [requireSignIn]);

  // ── Composer Plus Menu state ─────────────────────────────────────────────
  const docInputRef = useRef<HTMLInputElement>(null);
  const imgInputRef = useRef<HTMLInputElement>(null);
  // Map<attachment-id, object-URL> for image previews — cleaned up on removal
  const imagePreviewUrlsRef = useRef<Map<string, string>>(new Map());

  const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const getFileIcon = (filename: string, mime?: string): React.ReactNode => {
    const lower = (filename || "").toLowerCase();
    if (lower.endsWith(".xlsx") || lower.endsWith(".csv")) return <UiIcon name="spreadsheet" />;
    if (lower.endsWith(".png") || lower.endsWith(".jpg") || lower.endsWith(".jpeg") || lower.endsWith(".webp") || (mime && mime.startsWith("image/"))) return <UiIcon name="image" />;
    return <UiIcon name="document" />;
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setUploadError(null);

    if (attachedFiles.length + files.length > 5) {
      setUploadError(t.attachments?.maxFilesExceeded || "Maximum 5 files allowed per message");
      e.target.value = "";
      return;
    }

    const allowedExtensions = [".pdf", ".docx", ".txt", ".md", ".csv", ".xlsx", ".png", ".jpg", ".jpeg", ".webp"];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const lowerName = file.name.toLowerCase();
      const hasValidExt = allowedExtensions.some(ext => lowerName.endsWith(ext));
      if (!hasValidExt) {
        setUploadError(t.attachments?.unsupportedType || "Unsupported file type");
        continue;
      }
      if (file.size > 20 * 1024 * 1024) {
        setUploadError(`${file.name}: ${t.attachments?.fileTooLarge || "File exceeds 20MB limit"}`);
        continue;
      }

      const tempId = "temp-" + Math.random().toString(36).substring(2, 9);
      const mime = file.type || "application/octet-stream";

      // Generate preview URL for images immediately (so thumbnail renders before upload completes)
      if (mime.startsWith("image/")) {
        imagePreviewUrlsRef.current.set(tempId, URL.createObjectURL(file));
      }

      const newFileItem: AttachmentItem = {
        id: tempId,
        context_id: attachmentContextId || "",
        filename: file.name,
        content_type: mime,
        size_bytes: file.size,
        status: "uploading",
        upload_progress: 0,
      };

      setAttachedFiles(prev => [...prev, newFileItem]);

      (async () => {
        try {
          const presignRes = await presignAttachment({
            filename: file.name,
            content_type: mime,
            size_bytes: file.size,
            context_id: attachmentContextId || undefined,
            session_id: activeSessionId,
          });

          setAttachmentContextId(presignRes.context_id);

          // Move preview URL from tempId to real ID
          if (imagePreviewUrlsRef.current.has(tempId)) {
            imagePreviewUrlsRef.current.set(presignRes.attachment_id, imagePreviewUrlsRef.current.get(tempId)!);
            imagePreviewUrlsRef.current.delete(tempId);
          }

          setAttachedFiles(prev => prev.map(f => f.id === tempId ? {
            ...f,
            id: presignRes.attachment_id,
            context_id: presignRes.context_id,
            status: "uploading"
          } : f));

          await uploadFileToSignedUrl(
            presignRes.upload_url,
            file,
            mime,
            (progress) => {
              setAttachedFiles(prev => prev.map(f => f.id === presignRes.attachment_id ? {
                ...f,
                upload_progress: progress,
                status: progress >= 100 ? "processing" : "uploading"
              } : f));
            }
          );

          setAttachedFiles(prev => prev.map(f => f.id === presignRes.attachment_id ? {
            ...f,
            status: "processing"
          } : f));

          await completeAttachment(presignRes.attachment_id);

          setAttachedFiles(prev => prev.map(f => f.id === presignRes.attachment_id ? {
            ...f,
            status: "ready",
            upload_progress: 100
          } : f));
        } catch (err: any) {
          console.error("Upload error:", err);
          // Clean up preview URL on error
          if (imagePreviewUrlsRef.current.has(tempId)) {
            URL.revokeObjectURL(imagePreviewUrlsRef.current.get(tempId)!);
            imagePreviewUrlsRef.current.delete(tempId);
          }
          setAttachedFiles(prev => prev.map(f => (f.id === tempId) ? {
            ...f,
            status: "error",
            error: err.message || "Failed"
          } : f));
          setUploadError(err.message || t.attachments?.uploadFailed || "Upload failed");
        }
      })();
    }

    e.target.value = "";
  };

  const handleRemoveAttachedFile = async (fileId: string) => {
    const fileToRemove = attachedFiles.find(f => f.id === fileId);
    // Revoke image preview URL to prevent memory leaks
    if (imagePreviewUrlsRef.current.has(fileId)) {
      URL.revokeObjectURL(imagePreviewUrlsRef.current.get(fileId)!);
      imagePreviewUrlsRef.current.delete(fileId);
    }
    setAttachedFiles(prev => prev.filter(f => f.id !== fileId));
    if (fileToRemove && !fileToRemove.id.startsWith("temp-")) {
      try {
        await deleteAttachment(fileToRemove.id);
      } catch (err) {
        console.warn("Could not delete attachment:", err);
      }
    }
    if (attachedFiles.length <= 1) {
      setAttachmentContextId(null);
    }
  };

  const handleVoiceTranscript = (transcript: string) => {
    const spoken = transcript.trim();
    if (!spoken) return;
    setInput((prev) => {
      if (!prev) return spoken;
      return /\s$/.test(prev) ? `${prev}${spoken}` : `${prev} ${spoken}`;
    });
    setTimeout(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        const len = textareaRef.current.value.length;
        textareaRef.current.selectionStart = len;
        textareaRef.current.selectionEnd = len;
      }
    }, 50);
  };

  // Auto-grow chat composer up to ~5 lines using actual scrollHeight
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const resize = () => {
      el.style.height = "auto";
      const computed = window.getComputedStyle(el);
      const lineHeight = parseFloat(computed.lineHeight) || parseFloat(computed.fontSize) * 1.5;
      const padding = parseFloat(computed.paddingTop) + parseFloat(computed.paddingBottom);
      const minHeight = parseFloat(computed.minHeight) || 56;
      const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
      const maxHeight = Math.max(minHeight, Math.min(lineHeight * 5 + padding, viewportHeight * (viewportHeight <= 500 ? 0.22 : 0.28), 192));
      el.style.height = `${Math.max(minHeight, Math.min(el.scrollHeight, maxHeight))}px`;
      el.style.overflowY = el.scrollHeight > maxHeight ? "auto" : "hidden";
    };
    resize();
    let previousWidth = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth !== previousWidth) {
        previousWidth = el.clientWidth;
        resize();
      }
    });
    observer.observe(el);
    window.addEventListener("resize", resize);
    window.visualViewport?.addEventListener("resize", resize);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resize);
      window.visualViewport?.removeEventListener("resize", resize);
    };
  }, [input, isRTL]);


  // Persist guest workspace temporarily before external OAuth redirect so conversations survive
  useEffect(() => {
    if (!token && (messages.length > 0 || input.trim())) {
      sessionStorage.setItem(
        "mashwara_guest_workspace",
        JSON.stringify({ messages, input, selectedTemplate })
      );
    }
  }, [token, messages, input, selectedTemplate]);

  useEffect(() => {
    let active = true;
    if (token) {
      // Prefetch profile info silently to keep UI fresh
      const initialUser = useAuthStore.getState().user;
      getMe()
        .then((data) => {
          if (active && useAuthStore.getState().token === token && useAuthStore.getState().user === initialUser) setUser(data);
        })
        .catch((err) => {
          console.error("Failed to prefetch profile info", err);
        });
      // Fetch latest sessions silently
      fetchSessions();
    }
    return () => { active = false; };
  }, [token, setUser, fetchSessions]);

  useEffect(() => {
    if (messages.length > 0) {
      endOfChatRef.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "end" });
    }
  }, [messages]);

  const handleCloseTutorial = () => {
    setIsTutorialOpen(false);
  };

  const focusCouncilComposer = (prompt?: string) => {
    if (prompt !== undefined) setInput(prompt);
    setIsConveneBoardSelected(true);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "nearest" });
    });
  };

  const handleSend = async (e: React.FormEvent) => {
    if (isConveneBoardSelected) {
      handleConveneBoard();
    } else {
      handleStandardChat(e);
    }
  };

  const loadSession = async (sessionId: string) => {
    try {
      const data = await getSession(sessionId);
      setMessages(data.messages || []);
      setActiveSessionId(sessionId);
    } catch (err) {
      console.error("Failed to load session:", err);
      setActiveSessionId(undefined);
      setMessages([]);
      navigate("/", { replace: true });
    }
  };

  const handleSelectSession = (session: any | null) => {
    if (!session) {
      setActiveSessionId(undefined);
      setMessages([]);
      setInput("");
      setIsProcessing(false);
      navigate("/");
      return;
    }
    navigate(`/c/${session.id}`);
  };

  const handleStandardChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || isProcessing) return;

    const userText = input.trim();
    const currentContextId = attachmentContextId || undefined;
    const currentAttachedFiles = [...attachedFiles];
    setInput("");
    setAttachedFiles([]);
    setAttachmentContextId(null);
    setIsProcessing(true);

    try {
      let sessionId = activeSessionId;
      if (token && !sessionId) {
        const newSession = await createSession();
        sessionId = newSession.id;
        const derivedTitle = deriveSessionTitle(userText);
        newSession.title = derivedTitle;
        setActiveSessionId(newSession.id);
        addSession(newSession);
        updateSessionTitle(newSession.id, derivedTitle);
        navigate(`/c/${newSession.id}`, { replace: true });
      } else if (token && sessionId) {
        const currentSession = sessions.find((s) => s.id === sessionId);
        if (currentSession && (currentSession.title === "New Brainstorming Session" || !currentSession.title)) {
          const derivedTitle = deriveSessionTitle(userText);
          updateSessionTitle(sessionId, derivedTitle);
        }
      }

      const tempUserId = Date.now().toString();
      const tempAsstId = (Date.now() + 1).toString();
      
      setMessages(prev => [...prev, {
        id: tempUserId,
        role: "user",
        content: userText,
        attachment_context_id: currentContextId,
        attachments: currentAttachedFiles.length > 0 ? currentAttachedFiles : undefined,
        web_search_mode: webSearchMode,
      }]);
      setMessages(prev => [...prev, { id: tempAsstId, role: "assistant", content: "", thinking: "" }]);

      const recentHistory = messages.slice(-8).map(m => ({
        role: m.role,
        content: m.content || "",
        attachment_context_id: m.attachment_context_id,
        web_evidence: m.web_evidence,
        web_search_mode: m.web_search_mode,
      }));

      abortControllerRef.current = new AbortController();

      if (webSearchMode !== "off") {
        setIsResearching(true);
      }

      await streamStandardMessage(
        token ? (sessionId as string) : null,
        userText,
        (text) => {
          setMessages(prev => prev.map(m => m.id === tempAsstId ? { ...m, thinking: (m.thinking || "") + text } : m));
        },
        (text) => {
          setMessages(prev => prev.map(m => m.id === tempAsstId ? { ...m, content: (m.content || "") + text } : m));
        },
        (error) => {
          console.error(error);
          setIsProcessing(false);
          setIsResearching(false);
        },
        () => {
          setIsProcessing(false);
          setIsResearching(false);
        },
        abortControllerRef.current.signal,
        recentHistory,
        async (actionData) => {
          if (actionData.action === "start_mashwara") {
            const canonicalDilemma = actionData.decision_prompt || userText;
            const inheritedContextId = actionData.attachment_context_id || currentContextId;
            const inheritedWebEvidence = actionData.web_evidence;
            const inheritedSearchMode = actionData.web_search_mode || webSearchMode;
            abortControllerRef.current?.abort();
            setIsProcessing(false);
            setIsResearching(false);
            setMessages(prev => prev.map(m => m.id === tempAsstId ? { ...m, content: t.chat.conveneNotice, is_agentic: true } : m));
            await startMashwara(canonicalDilemma, tempAsstId, inheritedContextId, inheritedWebEvidence, inheritedSearchMode);
          }
        },
        currentContextId,
        webSearchMode,
        (sourcesData) => {
          setIsResearching(false);
          // Attach web evidence to the substantive user message and assistant turn
          setMessages(prev => prev.map(m => {
            if (m.id === tempUserId) {
              return { ...m, web_evidence: sourcesData, web_search_mode: webSearchMode };
            }
            if (m.id === tempAsstId) {
              return { ...m, web_evidence: sourcesData };
            }
            return m;
          }));
        }
      );
    } catch (err) {
      console.error(err);
      setIsProcessing(false);
    }
  };

  const handleUpdatePrompt = async () => {
    if (!editInput.trim() || isProcessing) return;
    setIsProcessing(true);
    setEditingMessageId(null);
    
    try {
      if (token && activeSessionId) {
        await deleteLastTurn(activeSessionId);
      }
      
      const userText = editInput.trim();
      setMessages(prev => prev.slice(0, -2)); 
      
      const tempUserId = Date.now().toString();
      const tempAsstId = (Date.now() + 1).toString();
      
      setMessages(prev => [...prev, { id: tempUserId, role: "user", content: userText }]);
      setMessages(prev => [...prev, { id: tempAsstId, role: "assistant", content: "", thinking: "" }]);

      const recentHistory = messages.slice(0, -2).slice(-8).map(m => ({
        role: m.role,
        content: m.content || ""
      }));

      abortControllerRef.current = new AbortController();

      await streamStandardMessage(
        token ? (activeSessionId as string) : null,
        userText,
        (text) => {
          setMessages(prev => prev.map(m => m.id === tempAsstId ? { ...m, thinking: (m.thinking || "") + text } : m));
        },
        (text) => {
          setMessages(prev => prev.map(m => m.id === tempAsstId ? { ...m, content: (m.content || "") + text } : m));
        },
        (error) => {
          console.error(error);
          setIsProcessing(false);
        },
        () => {
          setIsProcessing(false);
        },
        abortControllerRef.current.signal,
        recentHistory,
        async (actionData) => {
          if (actionData.action === "start_mashwara") {
            const canonicalDilemma = actionData.decision_prompt || userText;
            abortControllerRef.current?.abort();
            setIsProcessing(false);
            setMessages(prev => prev.map(m => m.id === tempAsstId ? { ...m, content: t.chat.conveneNotice, is_agentic: true } : m));
            await startMashwara(canonicalDilemma, tempAsstId);
          }
        }
      );
    } catch (err) {
      console.error(err);
      setIsProcessing(false);
    }
  };

  const startMashwara = async (
    dilemmaText: string,
    existingAsstMsgId?: string,
    attachedContextId?: string,
    inheritedWebEvidence?: any,
    inheritedSearchMode?: string
  ) => {
    const userText = dilemmaText.trim();
    if (!userText || isStartingMashwaraRef.current) return;

    isStartingMashwaraRef.current = true;
    setIsProcessing(true);
    setIsConveneBoardSelected(true);

    try {
      let sessionId = activeSessionId;
      if (token && !sessionId) {
        const newSession = await createSession();
        sessionId = newSession.id;
        const derivedTitle = deriveSessionTitle(userText);
        newSession.title = derivedTitle;
        setActiveSessionId(newSession.id);
        addSession(newSession);
        updateSessionTitle(newSession.id, derivedTitle);
        navigate(`/c/${newSession.id}`, { replace: true });
      } else if (token && sessionId) {
        const currentSession = sessions.find((s) => s.id === sessionId);
        if (currentSession && (currentSession.title === "New Brainstorming Session" || !currentSession.title)) {
          const derivedTitle = deriveSessionTitle(userText);
          updateSessionTitle(sessionId, derivedTitle);
        }
      }

      let targetAsstId = existingAsstMsgId;
      if (!targetAsstId) {
        const tempUserId = Date.now().toString();
        const tempAsstId = (Date.now() + 1).toString();
        targetAsstId = tempAsstId;
        setMessages(prev => [...prev, 
          { id: tempUserId, role: "user", content: userText },
          { id: tempAsstId, role: "assistant", content: t.chat.conveneNotice, is_agentic: true }
        ]);
      }

      const newMeetingData: ActiveMeetingData = {
        template: selectedTemplate,
        decisionTitle: userText,
        streams: {},
      };
      
      setActiveMeetingData(newMeetingData);
      setIsCanvasOpen(true);
      abortControllerRef.current = new AbortController();

      await streamChat(
        token ? (sessionId as string) : null,
        selectedTemplate,
        userText,
        (roles) => {
          setActiveMeetingData(prev => {
            if (!prev) return prev;
            const initialStreams: any = {};
            roles.forEach(r => {
              if (isVisibleExpert(r)) {
                initialStreams[r.key] = { text: "", thinking: "", status: "idle" };
              }
            });
            return { ...prev, rolesInfo: roles, streams: initialStreams };
          });
        },
        (agent, text) => {
          if (!isVisibleExpert({ key: agent })) return;
          setActiveMeetingData((prev: ActiveMeetingData | null) => {
            if (!prev || !prev.streams || !prev.streams[agent]) return prev;
            const updatedStreams = { ...prev.streams };
            updatedStreams[agent] = {
              ...updatedStreams[agent],
              thinking: updatedStreams[agent].thinking + text,
              status: "thinking"
            };
            return { ...prev, streams: updatedStreams };
          });
        },
        (agent, text) => {
          if (!isVisibleExpert({ key: agent })) return;
          setActiveMeetingData((prev: ActiveMeetingData | null) => {
            if (!prev || !prev.streams || !prev.streams[agent]) return prev;
            const updatedStreams = { ...prev.streams };
            updatedStreams[agent] = {
              ...updatedStreams[agent],
              text: updatedStreams[agent].text + text,
              status: "thinking"
            };
            return { ...prev, streams: updatedStreams };
          });
        },
        (agent, status, message) => {
          if (!isVisibleExpert({ key: agent })) return;
          setActiveMeetingData((prev: ActiveMeetingData | null) => {
            if (!prev || !prev.streams || !prev.streams[agent]) return prev;
            const updatedStreams = { ...prev.streams };
            updatedStreams[agent] = {
              ...updatedStreams[agent],
              status: status as "idle" | "thinking" | "done" | "waiting" | "error" | "cancelled",
              text: status === "error" ? updatedStreams[agent].text : message ? message : updatedStreams[agent].text
            };
            return { ...prev, streams: updatedStreams };
          });
        },
        (reportData) => {
          setActiveMeetingData((prev: ActiveMeetingData | null) => {
            if (!prev) return prev;
            return { ...prev, report: reportData };
          });
        },
        (err) => {
          console.error("Board error:", err);
          setActiveMeetingData(prev => {
            if (!prev || !prev.streams) return prev;
            const frozen: typeof prev.streams = {};
            for (const key of Object.keys(prev.streams)) {
              const stream = prev.streams[key];
              frozen[key] = {
                ...stream,
                status: err === "Generation stopped."
                  ? stream.status === "thinking" || stream.status === "waiting" ? "cancelled" : stream.status
                  : stream.status === "thinking" || stream.status === "waiting" ? "error" : stream.status,
              };
            }
            const cancelled = err === "Generation stopped.";
            return {
              ...prev,
              streams: frozen,
              consultationError: cancelled ? undefined : err,
              consultationCancelled: cancelled,
              phaseEvents: (prev.phaseEvents || []).map(event => event.status === "started" && cancelled ? { ...event, status: "cancelled" } : event),
            };
          });
          setIsProcessing(false);
          isStartingMashwaraRef.current = false;
          if (sessionId) loadSession(sessionId as string);
        },
        () => {
          setActiveMeetingData(prev => prev ? { ...prev, consultationComplete: Boolean(prev.report) && !prev.consultationError && !prev.consultationCancelled } : prev);
          setIsProcessing(false);
          isStartingMashwaraRef.current = false;
          if (sessionId) loadSession(sessionId as string);
        },
        abortControllerRef.current.signal,
        // onFinal: replace raw streamed text with clean post-processed version
        (agent: string, text: string, thinking: string) => {
          if (!isVisibleExpert({ key: agent })) return;
          setActiveMeetingData((prev: ActiveMeetingData | null) => {
            if (!prev || !prev.streams) return prev;
            const updatedStreams = { ...prev.streams };
            updatedStreams[agent] = {
              text,
              thinking,
              status: "done"
            };
            return { ...prev, streams: updatedStreams };
          });
        },
        // onChatSummary: replace convening notice in chat with rich companion summary
        (summaryText: string) => {
          if (targetAsstId && summaryText) {
            setMessages(prev => prev.map(m => m.id === targetAsstId ? { ...m, content: summaryText, is_agentic: true } : m));
          }
        },
        attachedContextId,
        (evidence: any) => {
          setActiveMeetingData(prev => prev ? { ...prev, evidence } : prev);
        },
        inheritedSearchMode || webSearchMode,
        inheritedWebEvidence,
        (webEv: any) => {
          // Attach web evidence to the meeting data and user turn
          setActiveMeetingData(prev => prev ? { ...prev, webEvidence: webEv } : prev);
        },
        (event: ConsultationPhaseEvent) => {
          setActiveMeetingData(prev => {
            if (!prev) return prev;
            const events = [...(prev.phaseEvents || [])];
            const index = events.findIndex(item => item.phase === event.phase);
            if (index >= 0) events[index] = { ...events[index], ...event };
            else events.push(event);
            return { ...prev, phaseEvents: events };
          });
        }
      );

    } catch (err) {
      console.error(err);
      setIsProcessing(false);
      isStartingMashwaraRef.current = false;
    }
  };

  const handleConveneBoard = async () => {
    if (!input.trim() || isProcessing) return;
    const userText = input.trim();
    const currentContextId = attachmentContextId || undefined;
    setInput("");
    setAttachedFiles([]);
    setAttachmentContextId(null);
    await startMashwara(userText, undefined, currentContextId);
  };

  return (
    <div className="app-shell flex relative overflow-hidden bg-slate-50 dark:bg-[#06080f] transition-colors">
      <div className="fixed inset-0 pointer-events-none z-0">
        <div className="absolute top-0 right-0 w-[600px] h-[600px] rounded-full bg-[radial-gradient(ellipse,rgba(99,102,241,0.08)_0%,transparent_70%)] dark:bg-[radial-gradient(ellipse,rgba(99,102,241,0.05)_0%,transparent_70%)]" />
        <div className="absolute inset-0 dot-pattern opacity-60 dark:opacity-30" />
      </div>

      <Sidebar 
        onSelectSession={handleSelectSession} 
        selectedSessionId={activeSessionId} 
        isOpen={isSidebarOpen}
        onClose={() => setIsSidebarOpen(false)}
        onOpenTutorial={() => setIsTutorialOpen(true)}
        onOpenAuthModal={() => setIsAuthModalOpen(true)}
      />

      <div className="flex-1 min-w-0 min-h-0 flex flex-col relative z-10 w-full lg:w-auto">
        <nav className="app-header relative px-3 sm:px-4 border-b border-slate-200 dark:border-white/5 flex items-center justify-between bg-slate-50/90 dark:bg-[#06080f]/90 backdrop-blur-xl shrink-0">
          <div className="flex items-center z-10">
            {!isSidebarOpen && (
              <button 
                type="button"
                onClick={() => setIsSidebarOpen(true)} 
                aria-label="Open sidebar"
                aria-expanded={isSidebarOpen}
                aria-controls="app-sidebar"
                className="ui-icon-button p-2 -ms-1 text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white rounded-lg hover:bg-slate-100 dark:hover:bg-white/5 transition-colors"
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="3" y1="12" x2="21" y2="12"></line><line x1="3" y1="6" x2="21" y2="6"></line><line x1="3" y1="18" x2="21" y2="18"></line></svg>
              </button>
            )}
          </div>

          {/* Center-aligned Homepage Logo */}
          <div className="app-brand absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 flex items-center gap-2.5 pointer-events-auto">
            <div className="w-8 h-8 rounded-lg bg-white shadow-md ring-1 ring-slate-900/5 flex items-center justify-center p-1">
              <img src="/boardroom-ai.svg" alt="Mashwara AI Logo" className="w-full h-full object-contain" />
            </div>
            <div className="w-px h-5 bg-slate-300 dark:bg-slate-700 hidden sm:block"></div>
            <LocalizedBrand className="text-lg font-extrabold tracking-tight" />
          </div>

          {/* Spacer to balance flex row */}
          <div className="w-8 z-10" aria-hidden="true" />
        </nav>

        <main className={`chat-thread ui-scroll-region flex-1 min-w-0 ${messages.length === 0 ? "flex flex-col overflow-hidden" : "overflow-y-auto"} p-3 sm:p-6 custom-scrollbar relative`}>
          <div className={`max-w-3xl mx-auto w-full min-w-0 ${messages.length === 0 ? "flex-1 flex flex-col justify-start pt-1 sm:pt-0 pb-4 gap-4" : "space-y-6 pb-4"}`}>
            {/* Guest Banner */}
            {!token && (
              <div className="shrink-0 mb-3 p-3.5 sm:p-4 rounded-2xl bg-amber-500/[0.08] dark:bg-amber-500/[0.06] border border-amber-500/25 flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-slide-up shadow-sm">
                <div className="min-w-0 flex items-start sm:items-center gap-3">
                  <div className="w-8 h-8 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0 mt-0.5 sm:mt-0">
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                  </div>
                  <div className="min-w-0 text-start">
                    <p className="text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-200">
                      {isRTL ? (
                        <>
                          آپ مہمان کے طور پر <LocalizedBrand firstClassName="font-bold text-slate-800 dark:text-slate-200" aiClassName="text-[#2563EB] font-black" className="mx-1" /> استعمال کر رہے ہیں۔ آپ کی گفتگو محفوظ نہیں ہوگی۔
                        </>
                      ) : (
                        t.guest.bannerNotice
                      )}
                    </p>
                    <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {t.guest.bannerSecondary}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsAuthModalOpen(true)}
                  className="w-full sm:w-auto min-h-11 self-start sm:self-center shrink-0 py-2 px-4 rounded-xl bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-500 hover:to-blue-600 text-white text-xs font-semibold shadow-sm transition-all cursor-pointer"
                >
                  {t.guest.signInCta}
                </button>
              </div>
            )}
            {messages.length === 0 && (
              <div className={`home-welcome min-h-0 flex-1 flex flex-col items-center overflow-x-hidden px-2 min-[360px]:px-3 sm:px-5 py-3 sm:py-6 ${areExamplePromptsOpen ? "justify-start overflow-y-auto overscroll-contain" : "justify-center overflow-y-hidden"}`}>
                <div className="home-welcome-logo inline-flex w-12 h-12 sm:w-14 sm:h-14 rounded-2xl bg-white shadow-lg shadow-blue-950/10 ring-1 ring-slate-900/5 items-center justify-center mb-4 p-2.5 dark:shadow-black/25">
                  <img src="/boardroom-ai.svg" alt="Mashwara AI Logo" className="w-full h-full object-contain drop-shadow-sm" />
                </div>
                <div className="w-full max-w-3xl min-w-0">
                  <h2 className="mx-auto max-w-2xl break-words text-balance text-[clamp(1.6rem,4.4vw,2.75rem)] font-bold leading-[1.18] tracking-tight text-slate-950 dark:text-white">{t.emptyState.title}</h2>
                  <p className="mx-auto mt-3 max-w-2xl break-words text-sm leading-relaxed text-slate-600 sm:text-base dark:text-slate-400">{t.emptyState.description}</p>

                  <ol aria-label={t.emptyState.stepsTitle} className="home-welcome-process mt-6 grid grid-cols-3 gap-2 text-start sm:gap-3">
                    {t.emptyState.steps.map((step, i) => (
                      <li key={step.title} className="min-w-0 rounded-2xl border border-slate-200/80 bg-white/80 px-2.5 py-3 text-center shadow-sm shadow-slate-950/[0.025] dark:border-white/[0.08] dark:bg-white/[0.035]">
                        <span aria-hidden="true" className="mx-auto mb-2 flex h-7 w-7 items-center justify-center rounded-lg bg-blue-600/10 text-xs font-bold text-blue-700 dark:text-blue-300">{i + 1}</span>
                        <span className="block break-words text-xs font-semibold leading-snug text-slate-800 sm:text-sm dark:text-slate-100">{step.title}</span>
                      </li>
                    ))}
                  </ol>

                  <div className="mx-auto mt-5 flex w-full max-w-xl flex-col items-stretch justify-center gap-2 sm:flex-row sm:items-center">
                    <button type="button" onClick={() => focusCouncilComposer()} className="inline-flex min-h-12 w-full min-w-0 items-center justify-center rounded-xl bg-blue-600 px-5 py-3 text-center text-sm font-semibold leading-snug text-white shadow-md shadow-blue-900/15 transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 sm:w-auto sm:min-w-40 dark:focus-visible:ring-offset-slate-950">
                      {t.emptyState.startCouncil}
                    </button>
                    <button type="button" onClick={() => setIsTutorialOpen(true)} className="inline-flex min-h-12 w-full min-w-0 items-center justify-center rounded-xl border border-slate-200 bg-white/70 px-5 py-3 text-center text-sm font-medium leading-snug text-slate-700 transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-white/10 dark:bg-white/[0.025] dark:text-slate-300 dark:hover:bg-white/[0.06] sm:w-auto">
                      {t.emptyState.tutorialButton}
                    </button>
                  </div>

                  <div className="home-scenarios mx-auto mt-3 w-full max-w-2xl min-w-0 text-start">
                    <button
                      id="welcome-example-toggle"
                      type="button"
                      aria-expanded={areExamplePromptsOpen}
                      aria-controls="welcome-example-list"
                      onClick={() => setAreExamplePromptsOpen(open => !open)}
                      className="group flex min-h-12 w-full min-w-0 items-center gap-3 rounded-xl px-3 py-2 text-start text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-slate-200 dark:hover:bg-white/[0.05]"
                    >
                      <span className="min-w-0 flex-1 break-words leading-snug">{t.emptyState.examplesTitle}</span>
                      <svg className={`h-4 w-4 shrink-0 text-slate-500 transition-transform duration-200 ${areExamplePromptsOpen ? "rotate-180" : ""}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="m6 9 6 6 6-6" />
                      </svg>
                    </button>
                    {areExamplePromptsOpen && (
                      <div
                        id="welcome-example-list"
                        ref={examplePromptListRef}
                        role="group"
                        aria-labelledby="welcome-example-toggle"
                        className="mt-1 grid grid-cols-1 gap-2 rounded-2xl border border-slate-200/80 bg-white/80 p-2 shadow-lg shadow-slate-950/[0.06] sm:grid-cols-2 sm:p-2.5 dark:border-white/[0.08] dark:bg-slate-950/95 dark:shadow-black/20"
                      >
                        {t.emptyState.suggestedPrompts.map((prompt) => (
                          <button
                            key={prompt}
                            type="button"
                            onClick={() => {
                              setAreExamplePromptsOpen(false);
                              focusCouncilComposer(prompt);
                            }}
                            className="group flex min-h-14 w-full min-w-0 items-center gap-3 rounded-xl border border-slate-200/70 bg-white px-3 py-3 text-start text-xs font-medium leading-relaxed text-slate-700 transition-colors hover:border-blue-300 hover:bg-blue-50/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-white/[0.07] dark:bg-white/[0.025] dark:text-slate-200 dark:hover:border-blue-400/30 dark:hover:bg-blue-500/[0.08] sm:text-sm"
                          >
                            <span className="min-w-0 flex-1 break-words">{prompt}</span>
                            <UiIcon name={isRTL ? "chevronLeft" : "chevronRight"} className="h-4 w-4 text-slate-400 transition-colors group-hover:text-blue-600 dark:group-hover:text-blue-300" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {messages.map((msg, index) => {
              const isLastUserMessage = msg.role === "user" && index === messages.map(m => m.role).lastIndexOf("user");
              
              return (
              <div key={msg.id} className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"} animate-slide-up group`}>
                {msg.role === "user" ? (
                  <div className="min-w-0 max-w-[94%] sm:max-w-[85%] flex flex-col items-end w-full">
                    {editingMessageId === msg.id ? (
                      <div className="w-full max-w-2xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-2xl p-3 shadow-lg">
                        <textarea
                          value={editInput}
                          onChange={(e) => setEditInput(e.target.value)}
                          className="w-full bg-transparent border-none focus:ring-0 resize-none text-slate-800 dark:text-slate-200 text-sm"
                          rows={3}
                          autoFocus
                        />
                        <div className="flex justify-end gap-2 mt-2">
                          <button onClick={() => setEditingMessageId(null)} className="px-4 py-1.5 rounded-lg text-sm font-medium text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors">
                            {t.common.cancel}
                          </button>
                          <button onClick={handleUpdatePrompt} className="px-4 py-1.5 rounded-lg text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white transition-colors">
                            {t.common.update}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="max-w-full min-w-0 break-words bg-blue-600 text-white rounded-2xl rounded-tr-sm rtl:rounded-tr-2xl rtl:rounded-tl-sm px-4 sm:px-5 py-3 sm:py-3.5 shadow-lg text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
                          {msg.content}
                          {msg.attachments && msg.attachments.length > 0 && (
                            <div className="flex flex-wrap gap-1.5 mt-2 pt-2 border-t border-blue-500/40">
                              {msg.attachments.map((att) => (
                                <span
                                  key={att.id || att.filename}
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-blue-700/60 text-white border border-blue-400/30 shadow-sm"
                                >
                                  <span>{getFileIcon(att.filename, att.content_type)}</span>
                                  <span className="max-w-[160px] truncate">{att.filename}</span>
                                  <span className="text-[10px] opacity-75">({formatFileSize(att.size_bytes)})</span>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-1 mt-1 mr-1 text-slate-400">
                          {isLastUserMessage && (
                            <button onClick={() => { setEditingMessageId(msg.id); setEditInput(msg.content); }} aria-label={t.chat.editPrompt} className="ui-icon-button p-1.5 hover:text-blue-500 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors" title={t.chat.editPrompt}>
                              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>
                            </button>
                          )}
                          <button onClick={() => handleCopy(msg.content, msg.id)} aria-label={t.chat.copyPrompt} className="ui-icon-button p-1.5 hover:text-slate-600 dark:hover:text-slate-300 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors" title={t.chat.copyPrompt}>
                            {copiedId === msg.id ? <svg className="w-4 h-4 text-emerald-500" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg> : <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" /></svg>}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                ) : (
                  <div className="w-full md:max-w-[85%] flex items-start gap-2 sm:gap-3">
                    <div className="w-8 h-8 rounded-full bg-white shadow-sm ring-1 ring-slate-900/5 flex items-center justify-center flex-shrink-0 p-1.5 hidden sm:flex">
                      <img src="/boardroom-ai.svg" alt="Avatar" className="w-full h-full object-contain" />
                    </div>
                    <div className="min-w-0 flex flex-col items-start w-full">
                      {(() => {
                        const { text, thinking } = (msg.role === "assistant" || msg.is_agentic)
                          ? (function() {
                              let t = msg.content || "";
                              let th = msg.thinking || "";
                              const match = t.match(/<think>([\s\S]*?)<\/think>/);
                              if (match) {
                                th = match[1];
                                t = t.replace(/<think>[\s\S]*?<\/think>/, "");
                              } else {
                                const openMatch = t.match(/<think>([\s\S]*)/);
                                if (openMatch && !msg.thinking) {
                                  th = openMatch[1];
                                  t = t.replace(/<think>[\s\S]*/, "");
                                }
                              }
                              return { text: t.trim(), thinking: th.trim() };
                            })()
                          : { text: msg.content, thinking: msg.thinking };

                        return (
                          <>
                          {thinking && (
                            <div className="mb-2 w-full max-w-xl">
                              <button 
                                onClick={() => setThinkingExpandedId(thinkingExpandedId === msg.id ? null : msg.id)}
                                className="max-w-full min-w-0 flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-300 transition-colors bg-slate-100 dark:bg-slate-800/50 px-3 py-1.5 rounded-full"
                              >
                                <svg className={`w-3.5 h-3.5 transition-transform ${thinkingExpandedId === msg.id ? "rotate-90" : ""}`} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
                                {isProcessing && index === messages.length - 1 ? (
                                  <span className="flex items-center gap-1">
                                    {t.chat.thinkingStatus}
                                  </span>
                                ) : <span className="min-w-0 truncate whitespace-nowrap">{t.chat.thoughtProcess}</span>}
                              </button>
                              {thinkingExpandedId === msg.id && (
                                <div className="mt-2 p-3 bg-slate-50 dark:bg-slate-800/30 border border-slate-200 dark:border-white/5 rounded-xl text-xs text-slate-600 dark:text-slate-400 whitespace-pre-wrap leading-relaxed max-h-60 overflow-y-auto custom-scrollbar">
                                  {thinking}
                                </div>
                              )}
                            </div>
                          )}
                          {text && (
                          <div className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-white/10 text-slate-800 dark:text-slate-200 rounded-2xl rounded-tl-sm px-3 sm:px-5 py-3 sm:py-3.5 shadow-sm text-sm leading-relaxed prose prose-slate dark:prose-invert max-w-none overflow-x-auto">
                            <ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>
                            {(() => {
                              const sources = msg.web_evidence?.sources || (index > 0 && messages[index - 1]?.role === "user" ? messages[index - 1]?.web_evidence?.sources : null);
                              if (!sources || sources.length === 0) return null;
                              return (
                                <div className="flex flex-wrap items-center gap-1.5 mt-2.5 pt-2.5 border-t border-slate-200/70 dark:border-slate-800 not-prose">
                                  <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 flex items-center gap-1">
                                    <UiIcon name="globe" /> {t.webSearch?.sourcesTitle || "Sources"}:
                                  </span>
                                  {sources.map((s: any) => (
                                    <a
                                      key={s.id || s.url}
                                      href={s.url}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-blue-600 dark:text-blue-400 transition-colors"
                                      title={s.title || s.domain}
                                    >
                                      <span className="max-w-[140px] truncate">{s.title || s.domain}</span>
                                      <span className="text-[9px] text-slate-400">↗</span>
                                    </a>
                                  ))}
                                </div>
                              );
                            })()}
                          </div>
                          )}
                          {!text && !thinking && isProcessing && index === messages.length - 1 && !msg.is_agentic && (
                            <div className="flex items-center gap-2 text-slate-400 dark:text-slate-500 text-sm font-medium italic mt-2 ml-1">
                              <svg className="animate-spin w-4 h-4" viewBox="0 0 24 24" fill="none"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>
                              {t.chat.chiefOfStaffTyping}
                            </div>
                          )}
                          <div className="flex items-center gap-1 mt-1 ml-1 text-slate-400">
                            <button onClick={() => handleCopy(text, msg.id)} aria-label={t.chat.copyText} className="ui-icon-button p-1.5 hover:text-slate-600 dark:hover:text-slate-300 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors" title={t.chat.copyText}>
                              {copiedId === msg.id ? <svg className="w-4 h-4 text-emerald-500" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg> : <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" /></svg>}
                            </button>
                          </div>
                          </>
                        );
                      })()}
                      {(() => {
                        const targetMeetingId = msg.meeting_id || msg.meeting?.id || (msg.is_agentic ? activeMeetingData?.id : undefined);
                        const isFinished = !(isProcessing && index === messages.length - 1);
                        if (msg.is_agentic && targetMeetingId && isFinished) {
                          return <SummaryAudioPlayer meetingId={targetMeetingId} />;
                        }
                        return null;
                      })()}
                      {msg.is_agentic && (
                        <button 
                          onClick={() => {
                            if (msg.meeting) {
                              const dbStreamsData = msg.meeting?.streams_data || {};
                              const streamsObj = Object.fromEntries(
                                Object.entries(dbStreamsData).filter(([k]) => k !== "_roles")
                              ) as Record<string, { status: "idle" | "thinking" | "done" | "waiting" | "error" | "cancelled"; thinking: string; text: string }>;

                              setActiveMeetingData({
                                id: msg.meeting?.id,
                                template: msg.meeting?.template || "AUTO",
                                decisionTitle: msg.meeting?.prompt || t.canvas.boardMeeting,
                                report: msg.meeting?.report_data,
                                rolesInfo: dbStreamsData._roles || [],
                                streams: streamsObj,
                                evidence: dbStreamsData._evidence,
                                webEvidence: dbStreamsData._web_evidence,
                              });
                              setIsCanvasOpen(true);
                            } else if (activeMeetingData) {
                              setIsCanvasOpen(true);
                            }
                          }}
                          className={`mt-3 min-h-11 max-w-full min-w-0 flex items-center gap-2 px-3 sm:px-4 py-2 bg-gradient-to-r from-blue-50 to-indigo-50 dark:from-blue-500/10 dark:to-indigo-500/10 hover:from-blue-100 hover:to-indigo-100 dark:hover:from-blue-500/20 dark:hover:to-indigo-500/20 border border-blue-200/50 dark:border-blue-500/20 text-blue-700 dark:text-blue-300 text-xs sm:text-sm text-start font-medium rounded-xl transition-all shadow-sm ${
                            isProcessing && index === messages.length - 1 ? 'animate-pulse' : ''
                          }`}
                        >
                          {isProcessing && index === messages.length - 1 ? (
                            <svg className="animate-spin w-4 h-4 text-blue-600 dark:text-blue-400" viewBox="0 0 24 24" fill="none"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>
                          ) : (
                            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                          )}
                          {isProcessing && index === messages.length - 1 ? t.chat.deliberating : t.chat.openReport}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
              );
            })}
            <div ref={endOfChatRef} />
          </div>
        </main>

        {/* Input Command Center */}
        <div className="chat-composer relative shrink-0 p-3 sm:px-6 sm:pt-3 sm:pb-5 bg-gradient-to-t from-slate-50 via-slate-50/90 dark:from-[#06080f] dark:via-[#06080f]/90 to-transparent z-20">
          <div className="max-w-3xl mx-auto relative pointer-events-auto">

            {/* Hidden file inputs — triggered via Plus menu */}
            <input
              ref={docInputRef}
              type="file"
              multiple
              accept=".pdf,.docx,.txt,.md,.csv,.xlsx"
              onChange={handleFileSelect}
              className="hidden"
              aria-hidden="true"
            />
            <input
              ref={imgInputRef}
              type="file"
              multiple
              accept=".png,.jpg,.jpeg,.webp"
              onChange={handleFileSelect}
              className="hidden"
              aria-hidden="true"
            />

            <div className={`bg-white dark:bg-slate-900/90 backdrop-blur-md border rounded-2xl shadow-lg dark:shadow-none overflow-visible transition-all ${isConveneBoardSelected ? 'border-blue-500/50 shadow-blue-500/10 ring-1 ring-blue-500/20' : 'border-slate-200 dark:border-white/10 focus-within:ring-2 focus-within:ring-blue-500/50'}`}>

              {/* ── Attachment area (above textarea) ─────────────────────── */}
              {(() => {
                const imageFiles = attachedFiles.filter(f => f.content_type.startsWith("image/"));
                const docFiles   = attachedFiles.filter(f => !f.content_type.startsWith("image/"));
                if (attachedFiles.length === 0) return null;
                return (
                  <div className="composer-attachments max-h-[24dvh] overflow-y-auto overscroll-contain px-3 pt-3 pb-0">
                    {/* Image thumbnails row */}
                    {imageFiles.length > 0 && (
                      <div className="flex gap-2 mb-2 overflow-x-auto pb-1">
                        {imageFiles.map(file => {
                          const previewUrl = imagePreviewUrlsRef.current.get(file.id);
                          return (
                            <div
                              key={file.id}
                              className="relative flex-shrink-0 w-14 h-14 rounded-xl overflow-hidden ring-1 ring-slate-200/80 dark:ring-white/10 bg-slate-100 dark:bg-slate-800 shadow-sm"
                              title={file.filename}
                            >
                              {previewUrl ? (
                                <img src={previewUrl} alt={file.filename} className="w-full h-full object-cover" />
                              ) : (
                                <div className="w-full h-full flex items-center justify-center"><UiIcon name="image" className="w-6 h-6" /></div>
                              )}
                              {/* Status overlay */}
                              {(file.status === "uploading" || file.status === "processing") && (
                                <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
                                  <span className="text-white text-[10px] font-bold">
                                    {file.status === "uploading" ? `${file.upload_progress || 0}%` : "…"}
                                  </span>
                                </div>
                              )}
                              {file.status === "error" && (
                                <div className="absolute inset-0 bg-red-900/50 flex items-center justify-center">
                                  <UiIcon name="alert" className="w-4 h-4 text-white" />
                                </div>
                              )}
                              {/* Remove × */}
                              <button
                                type="button"
                                onClick={() => handleRemoveAttachedFile(file.id)}
                                aria-label={`Remove ${file.filename}`}
                                className="absolute top-0.5 right-0.5 w-5 h-5 rounded-full bg-black/60 hover:bg-black/80 flex items-center justify-center text-white text-[10px] transition-colors"
                              >
                                <UiIcon name="close" className="w-3 h-3" />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {/* Document chips */}
                    {docFiles.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mb-2">
                        {docFiles.map(file => (
                          <div
                            key={file.id}
                            className="min-w-0 inline-flex items-center gap-1.5 ps-2.5 pe-1 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700/80 text-xs font-medium text-slate-700 dark:text-slate-200 shadow-sm max-w-full sm:max-w-[260px] transition-all"
                          >
                            <span className="text-sm flex-shrink-0">{getFileIcon(file.filename, file.content_type)}</span>
                            <span className="truncate">{file.filename}</span>
                            {/* Status badge */}
                            {file.status === "uploading" ? (
                              <span className="flex items-center gap-1 text-[10px] text-blue-500 whitespace-nowrap flex-shrink-0">
                                <svg className="animate-spin w-3 h-3" viewBox="0 0 24 24" fill="none">
                                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                                </svg>
                                {file.upload_progress || 0}%
                              </span>
                            ) : file.status === "processing" ? (
                              <span className="flex items-center gap-1 text-[10px] text-amber-500 whitespace-nowrap flex-shrink-0">
                                <svg className="animate-spin w-3 h-3" viewBox="0 0 24 24" fill="none">
                                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                                </svg>
                                {t.attachments?.processing || "Processing…"}
                              </span>
                            ) : file.status === "ready" ? (
                              <span title={t.attachments?.ready || "Ready"}><UiIcon name="check" className="w-3.5 h-3.5 text-emerald-500" /></span>
                            ) : (
                              <span title={file.error || t.attachments?.error || "Error"}><UiIcon name="alert" className="w-3.5 h-3.5 text-red-500" /></span>
                            )}
                            <button
                              type="button"
                              onClick={() => handleRemoveAttachedFile(file.id)}
                              aria-label={`Remove ${file.filename}`}
                              className="flex-shrink-0 w-7 h-7 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-white hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors text-xs"
                            >
                              <UiIcon name="close" className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}



              {uploadError && (
                <div className="px-4 pt-2 text-xs text-red-500 font-medium flex items-center gap-1">
                  <UiIcon name="alert" />
                  <span>{uploadError}</span>
                  <button type="button" onClick={() => setUploadError(null)} aria-label={t.common.close} className="ml-auto text-slate-400 hover:text-slate-600 text-xs"><UiIcon name="close" className="w-3.5 h-3.5" /></button>
                </div>
              )}

              {/* Textarea — visually dominant */}
              <textarea
                ref={textareaRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={t.chat.inputPlaceholder}
                aria-label={t.chat.inputPlaceholder}
                className="w-full bg-transparent border-none py-3.5 sm:py-4 px-4 sm:px-5 text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:ring-0 resize-none custom-scrollbar text-sm sm:text-base outline-none"
                rows={1}
                style={{ minHeight: '56px' }}
              />

              <div className="relative min-h-[44px] flex items-center justify-between gap-1 px-1 sm:px-2 pb-2">

                {/* LEFT: + (Plus) and Convene toggle — hidden during voice */}
                <div className={`min-w-0 flex items-center gap-1 sm:gap-2 relative transition-opacity duration-150 ${isVoiceActive ? 'hidden' : 'flex'}`}>

                  {/* Plus button — replaces paperclip + web dropdown */}
                  <ComposerPlusMenu
                    docInputRef={docInputRef}
                    imgInputRef={imgInputRef}
                    webSearchMode={webSearchMode}
                    onWebSearchModeChange={setWebSearchMode}
                    disabled={isProcessing || attachedFiles.length >= 5}
                  />

                  {/* Convene Toggle */}
                  <button
                    type="button"
                    onClick={() => setIsConveneBoardSelected(!isConveneBoardSelected)}
                    aria-label={t.chat.conveneToggle}
                    aria-pressed={isConveneBoardSelected}
                    title={t.chat.conveneToggle}
                    className={`flex min-h-11 min-w-11 items-center justify-center gap-1 px-2 sm:px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${isConveneBoardSelected ? 'bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-400 ring-1 ring-blue-500/50' : 'text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'}`}
                  >
                    <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
                    </svg>
                    <span className="hidden min-[480px]:inline whitespace-nowrap">{t.chat.conveneToggle}</span>
                  </button>
                </div>

                {/* RIGHT: Template selector + Mic + Send/Stop */}
                <div className={`flex shrink-0 items-center gap-1 sm:gap-2 sm:pr-1 ${isVoiceActive ? 'w-full' : ''}`}>

                  {/* Template / Model selector — right side, before mic */}
                  {!isVoiceActive && (
                    <div className="relative">
                      <button
                        ref={templateButtonRef}
                        type="button"
                        onClick={() => setIsDropdownOpen(!isDropdownOpen)}
                        aria-haspopup="true"
                        aria-expanded={isDropdownOpen}
                        title={t.templates[selectedTemplate]?.name || TEMPLATES[selectedTemplate as keyof typeof TEMPLATES].name}
                        className="min-h-11 flex flex-shrink-0 items-center gap-1 sm:gap-2 text-xs font-medium whitespace-nowrap bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 px-2 sm:px-3 py-1.5 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
                      >
                        <span className="max-w-[48px] min-[360px]:max-w-[76px] sm:max-w-none truncate whitespace-nowrap">
                          {t.templates[selectedTemplate]?.name || TEMPLATES[selectedTemplate as keyof typeof TEMPLATES].name}
                        </span>
                        <svg className={`w-3 h-3 transition-transform ${isDropdownOpen ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                        </svg>
                      </button>

                      {isDropdownOpen && (
                        <>
                          <Popover anchorRef={templateButtonRef} onClose={() => setIsDropdownOpen(false)} side="top" align="end" width={320} className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl animate-fade-in">
                            {Object.keys(TEMPLATES).map((key) => (
                              <button
                                key={key}
                                type="button"
                                onClick={() => {
                                  setSelectedTemplate(key);
                                  setIsDropdownOpen(false);
                                }}
                                className={`w-full text-start px-4 py-3 text-sm transition-colors ${selectedTemplate === key ? 'bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400 font-medium' : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700'}`}
                              >
                                <div className="font-medium">{t.templates[key]?.name || TEMPLATES[key as keyof typeof TEMPLATES].name}</div>
                                <div className="text-[10px] text-slate-500 mt-0.5 leading-relaxed">{t.templates[key]?.description || TEMPLATES[key as keyof typeof TEMPLATES].description}</div>
                              </button>
                            ))}
                          </Popover>
                        </>
                      )}
                    </div>
                  )}

                  {/* Researching indicator */}
                  {isResearching && !isVoiceActive && (
                    <span className="hidden sm:inline-flex items-center gap-1.5 text-xs text-blue-600 dark:text-blue-400 animate-pulse px-2.5 py-0.5 bg-blue-50 dark:bg-blue-900/30 rounded-full font-medium">
                      <svg className="w-3 h-3 animate-spin text-blue-500" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                      </svg>
                      <span>{t.webSearch?.researching || "Searching the web..."}</span>
                    </span>
                  )}

                  {/* Mic */}
                  {!isProcessing && (
                    <VoiceRecorder
                      onTranscriptReady={handleVoiceTranscript}
                      disabled={isProcessing}
                      onActiveChange={setIsVoiceActive}
                    />
                  )}

                  {/* Send / Stop */}
                  {!isVoiceActive && (
                    isProcessing ? (
                      <button
                        type="button"
                        onClick={() => {
                          abortControllerRef.current?.abort();
                          setActiveMeetingData(prev => {
                            if (!prev || !prev.streams) return prev;
                            const frozen: typeof prev.streams = {};
                            for (const key of Object.keys(prev.streams)) {
                              frozen[key] = { ...prev.streams![key], status: "done" };
                            }
                            return { ...prev, streams: frozen };
                          });
                          setIsProcessing(false);
                        }}
                        aria-label={t.chat.stopTooltip}
                        className="ui-icon-button rounded-full flex items-center justify-center bg-red-100 hover:bg-red-200 dark:bg-red-500/20 dark:hover:bg-red-500/30 text-red-600 dark:text-red-400 transition-colors shadow-sm"
                        title={t.chat.stopTooltip}
                      >
                        <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24">
                          <rect x="6" y="6" width="12" height="12" rx="2" ry="2" />
                        </svg>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={handleSend}
                        disabled={!input.trim() || attachedFiles.some(f => f.status === "uploading" || f.status === "processing")}
                        aria-label={t.chat.sendTooltip}
                        className={`ui-icon-button rounded-full flex items-center justify-center transition-all shadow-sm ${
                          (!input.trim() || attachedFiles.some(f => f.status === "uploading" || f.status === "processing"))
                            ? 'bg-slate-100 dark:bg-slate-800 text-slate-400 cursor-not-allowed'
                            : isConveneBoardSelected
                            ? 'bg-gradient-to-r from-blue-600 to-blue-800 text-white hover:scale-105 shadow-blue-500/20'
                            : 'bg-blue-500 text-white hover:scale-105 hover:bg-blue-600'
                        }`}
                        title={t.chat.sendTooltip}
                      >
                        <svg className={`w-4 h-4 ${isRTL ? "-scale-x-100" : ""}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 12h14M12 5l7 7-7 7" />
                        </svg>
                      </button>
                    )
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Meeting Canvas Slide-over */}
        {activeMeetingData && (
          <MeetingCanvas
            isOpen={isCanvasOpen}
            onClose={() => setIsCanvasOpen(false)}
            report={activeMeetingData.report}
            streams={activeMeetingData.streams}
            isProcessing={isProcessing}
            template={activeMeetingData.template}
            decisionTitle={activeMeetingData.decisionTitle}
            rolesInfo={activeMeetingData.rolesInfo}
            meetingId={activeMeetingData.id}
            phaseEvents={activeMeetingData.phaseEvents}
            consultationError={activeMeetingData.consultationError}
            consultationComplete={activeMeetingData.consultationComplete}
            consultationCancelled={activeMeetingData.consultationCancelled}
            evidence={activeMeetingData.evidence}
            webEvidence={activeMeetingData.webEvidence}
          />
        )}
        <TutorialModal isOpen={isTutorialOpen} onClose={handleCloseTutorial} />
        
        {/* Auth Modal triggered on-demand for guests */}
        <AuthModal
          isOpen={isAuthModalOpen}
          notice={(location.state as { sessionExpired?: boolean } | null)?.sessionExpired ? t.auth.sessionExpired : undefined}
          onClose={() => {
            setIsAuthModalOpen(false);
            const successDestination = authSuccessRedirectRef.current;
            authSuccessRedirectRef.current = null;
            if (successDestination) navigate(successDestination, { replace: true, state: null });
            else if (location.pathname === "/signin") navigate("/", { replace: true, state: null });
          }}
          onSuccess={() => {
            setIsAuthModalOpen(false);
            fetchSessions();
            if (location.pathname === "/signin") {
              const returnTo = (location.state as { returnTo?: string } | null)?.returnTo;
              authSuccessRedirectRef.current = returnTo || "/";
            }
          }}
        />
      </div>
    </div>
  );
}
