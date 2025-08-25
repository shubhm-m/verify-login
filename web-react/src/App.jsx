import React, { useState, useRef, useEffect } from "react";
import QRCode from "react-qr-code";


function App() {
  const [qrCode, setQrCode] = useState(null);
  const [loading, setLoading] = useState(false);
  const [requestId, setRequestId] = useState(null);
  const [status, setStatus] = useState(null);
  const [expired, setExpired] = useState(false);
  const [vcResult, setVcResult] = useState(null);
  const pollingTimeoutRef = useRef(null);
  // Timer removed

  const handleGenerateLink = async () => {
    setLoading(true);
    setQrCode(null);
    setRequestId(null);
    setStatus(null);
    setExpired(false);
    setVcResult(null);
    if (pollingTimeoutRef.current) {
      clearTimeout(pollingTimeoutRef.current);
      pollingTimeoutRef.current = null;
    }
    try {
      // Build the POST body as per your curl
      const postBody = {
        clientId: "https://verify.crabdance.com",
        nonce: "MTc1NTc2OTU5MjE5Mg==",
        presentationDefinition: {
          id: "c4822b58-7fb4-454e-b827-f8758fe27f9a",
          purpose: "Relying party is requesting your digital ID for the purpose of Self-Authentication",
          format: {
            ldp_vc: {
              proof_type: ["Ed25519Signature2020"]
            }
          },
          input_descriptors: [
            {
              id: "id card credential",
              format: {
                ldp_vc: {
                  proof_type: ["Ed25519Signature2020"]
                }
              },
              constraints: {
                fields: [
                  {
                    path: ["$.type"],
                    filter: { type: "object", pattern: "DNID" }
                  }
                ]
              }
            }
          ]
        }
      };
      const res = await fetch('https://verify.crabdance.com/v1/verify/vp-request', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': '*/*'
        },
        body: JSON.stringify(postBody)
      });
      if (!res.ok) throw new Error('Failed to get vp-request');
      const data = await res.json();
      // Use the real requestId and transactionId
      const { requestId: realRequestId, transactionId: realTransactionId, authorizationDetails } = data;
      // Build OpenID4VP link from backend response
      function urlEnc(s) { return encodeURIComponent(s); }
      const auth = authorizationDetails;
      const clientId = auth.clientId;
      const responseType = auth.responseType;
      const responseUri = auth.responseUri;
      const nonce = auth.nonce;
      const state = realRequestId;
      const presDefStr = JSON.stringify(auth.presentationDefinition);
      const clientMeta = JSON.stringify({
        client_name: clientId,
        vp_formats: {
          ldp_vp: {
            proof_type: ["Ed25519Signature2018", "Ed25519Signature2020", "RsaSignature2018"]
          }
        }
      });
      const link = `openid4vp://authorize?client_id=${urlEnc(clientId)}&response_type=${urlEnc(responseType)}&response_mode=direct_post&nonce=${urlEnc(nonce)}&state=${urlEnc(state)}&response_uri=${urlEnc("https://verify.crabdance.com/v1/verify" + responseUri)}&presentation_definition=${urlEnc(presDefStr)}&client_metadata=${urlEnc(clientMeta)}`;
      setQrCode(link);
      setRequestId(realRequestId);
      setStatus("ACTIVE");
      // Store transactionId for result API
      setVcResult({ transactionId: realTransactionId });
    } catch (e) {
      setStatus("ERROR");
    }
    setLoading(false);
  };

  // Polling effect for status
  useEffect(() => {
    let stopped = false;
    let failureCount = 0;
    const maxFailures = 5;
    const baseDelay = 2000;
    async function pollStatus() {
      if (!requestId || stopped) return;
      try {
        const res = await fetch(`https://verify.crabdance.com/v1/verify/vp-request/${requestId}/status`);
        if (!res.ok) throw new Error('Network error');
        const data = await res.json();
        failureCount = 0; // reset on success
        if (data.status === "ACTIVE") {
          setStatus("ACTIVE");
          pollingTimeoutRef.current = setTimeout(pollStatus, baseDelay);
        } else if (data.status === "EXPIRED") {
          setStatus("EXPIRED");
          setExpired(true);
          pollingTimeoutRef.current = null;
        } else if (data.status === "VP_SUBMITTED") {
          setStatus("VP_SUBMITTED");
          pollingTimeoutRef.current = null;
          // Use transactionId from vp-request API (stored in vcResult)
          if (vcResult && vcResult.transactionId) {
            console.log('Calling result API with transactionId:', vcResult.transactionId);
            fetchResult(vcResult.transactionId);
          } else {
            setStatus("ERROR");
          }
        }
      } catch (e) {
        failureCount++;
        if (failureCount >= maxFailures) {
          setStatus("ERROR");
          pollingTimeoutRef.current = null;
          return;
        }
        // Exponential backoff: wait longer after each failure
        const delay = baseDelay * Math.pow(2, failureCount);
        pollingTimeoutRef.current = setTimeout(pollStatus, delay);
      }
    }
    if (requestId && status === "ACTIVE") {
      pollStatus();
    }
    return () => {
      stopped = true;
      if (pollingTimeoutRef.current) {
        clearTimeout(pollingTimeoutRef.current);
        pollingTimeoutRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestId, status]);

  // Fetch result using transactionId from vp-request
  const fetchResult = async (transactionId) => {
    try {
      if (!transactionId) return;
      const res = await fetch(`https://verify.crabdance.com/v1/verify/vp-result/${transactionId}`);
      const data = await res.json();
      if (data.vcResults && data.vcResults.length > 0) {
        const vc = data.vcResults[0];
        let credentialSubject = null;
        let logoUrl = null;
        let verificationStatus = vc.verificationStatus;
        try {
          const parsed = JSON.parse(vc.vc);
          credentialSubject = parsed.credential.credentialSubject;
          logoUrl = parsed.issuerLogo?.url || null;
        } catch {
          credentialSubject = null;
        }
        setVcResult({
          transactionId: data.transactionId,
          credentialSubject,
          logoUrl,
          verificationStatus,
          status: verificationStatus === "SUCCESS" ? "SUCCESS" : (verificationStatus === "INVALID" ? "INVALID" : "FAILED")
        });
      }
    } catch (e) {
      // handle error
    }
  };

  // No need for old polling cleanup, handled above

  // UI rendering
  if (vcResult && vcResult.status === "SUCCESS" && vcResult.credentialSubject) {
    // Exclude 'id' field
    const profileFields = Object.entries(vcResult.credentialSubject).filter(([key]) => key !== "id");
    const prettyLabels = {
      stateProvinceDistrict: "State Province District",
      address: "Address",
      gender: "Gender",
      icaoMRZ: "IcaoMRZ",
      uniqueIdentityNumber: "Unique Identity Number",
      dateOfBirth: "Date Of Birth",
      forenames: "Forenames",
      votingGroup: "Voting Group",
      icaoEAC: "IcaoEAC",
      secondSurname: "Second Surname",
      placeOfBirthCode: "Place Of Birth Code",
      issueDate: "Issue Date",
      firstSurname: "First Surname",
      maritalStatus: "Marital Status",
      cardNumber: "Card Number",
      expirationDate: "Expiration Date"
    };
    const forenames = vcResult.credentialSubject.forenames;
    return (
      <div style={{
        minHeight: "100vh",
        width: "100vw",
        background: "linear-gradient(135deg, #1e3c72 0%, #2a5298 100%)",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "flex-start",
        paddingTop: 60,
        fontFamily: "'Segoe UI', 'Roboto', 'Arial', sans-serif"
      }}>
        <div style={{ color: "#fff", fontSize: 28, fontWeight: 700, marginBottom: 18, letterSpacing: 0.5, textAlign: "center" }}>
          You Are Logged in Successfully
        </div>
        <div style={{ color: "#fff", fontSize: 22, fontWeight: 500, marginBottom: 18, textAlign: "center" }}>
          Hello {forenames}
        </div>
        <div style={{
          margin: "0 auto",
          background: "#fff",
          borderRadius: 18,
          boxShadow: "0 2px 16px 0 rgba(0,0,0,0.08)",
          maxWidth: 480,
          width: "100%",
          padding: 0,
        }}>
          <div style={{
            display: "flex",
            alignItems: "center",
            borderTopLeftRadius: 18,
            borderTopRightRadius: 18,
            padding: "24px 24px 12px 24px",
            borderBottom: "1px solid #f0f0f0",
            background: "#fff",
          }}>
            {vcResult.logoUrl && (
              <img src={vcResult.logoUrl} alt="logo" style={{ width: 48, height: 48, borderRadius: 8, marginRight: 16, objectFit: "contain", background: "#fff" }} />
            )}
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 700, fontSize: 22, color: "#222" }}>DNID</div>
              <span style={{
                display: "inline-block",
                background: "#e6f9ed",
                color: "#21a366",
                fontWeight: 500,
                fontSize: 16,
                borderRadius: 16,
                padding: "2px 16px",
                marginTop: 4,
              }}>Valid</span>
            </div>
          </div>
          <div style={{ padding: 24 }}>
            <div style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: 12,
              fontSize: 15,
              color: "#444",
            }}>
              {/* Left column */}
              <div>
                {profileFields.slice(0, 8).map(([key, value]) => (
                  <div key={key} style={{ marginBottom: 8 }}>
                    <span style={{ color: "#888" }}>{prettyLabels[key] || key}</span><br /><b>{value}</b>
                  </div>
                ))}
              </div>
              {/* Right column */}
              <div>
                {profileFields.slice(8).map(([key, value]) => (
                  <div key={key} style={{ marginBottom: 8 }}>
                    <span style={{ color: "#888" }}>{prettyLabels[key] || key}</span><br /><b>{value}</b>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (vcResult && vcResult.status === "INVALID") {
    return (
      <div style={{
        minHeight: "100vh",
        minWidth: "100vw",
        background: "linear-gradient(135deg, #a1c4fd 0%, #c2e9fb 100%)",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        fontFamily: "'Segoe UI', 'Roboto', 'Arial', sans-serif",
        position: "fixed",
        top: 0,
        left: 0
      }}>
        <div style={{
          background: "#fff",
          borderRadius: 16,
          boxShadow: "0 4px 24px 0 rgba(0,0,0,0.08)",
          padding: 40,
          minWidth: 340,
          maxWidth: 400,
          textAlign: "center"
        }}>
          <h1 style={{ color: "#d32f2f", marginBottom: 16, fontWeight: 700, fontSize: 28 }}>Login Failed</h1>
          <h2 style={{ color: "#b71c1c", margin: 0, fontWeight: 500, fontSize: 20 }}>INVALID VC</h2>
          <button
            style={{
              background: "#2196f3",
              color: "#fff",
              border: "none",
              borderRadius: 8,
              padding: "12px 32px",
              fontSize: 18,
              fontWeight: 600,
              cursor: "pointer",
              marginTop: 32
            }}
            onClick={() => {
              setVcResult(null);
              setQrCode(null);
              setRequestId(null);
              setStatus(null);
              setExpired(false);
            }}
          >
            Home
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={{
      height: "100vh",
      width: "100vw",
      background: "#f6fafd",
      display: "flex",
      flexDirection: "row",
      fontFamily: "'Segoe UI', 'Roboto', 'Arial', sans-serif",
      boxSizing: "border-box",
      overflow: "hidden",
      margin: 0,
      padding: 0
    }}>
      {/* Left Side - Image */}
      <div style={{
        width: "70%",
        height: "100vh",
        display: "flex",
        alignItems: "stretch",
        justifyContent: "center",
        background: "#f6fafd",
        margin: 0,
        padding: 0,
        border: 0,
        borderRadius: 0
      }}>
        <img
          src="https://static.vecteezy.com/system/resources/previews/023/882/103/non_2x/kyc-know-your-customer-concept-business-verifying-of-clients-identity-and-assessing-their-suitability-businesspeople-learning-customer-profile-illustration-vector.jpg"
          alt="KYC Know Your Customer"
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            border: 0,
            borderRadius: 0,
            margin: 0,
            padding: 0
          }}
        />
      </div>
      {/* Right Side - Login Form */}
      <div style={{
        width: "30%",
        height: "100vh",
        minWidth: 340,
        maxWidth: 420,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#fff",
        margin: 0,
        padding: 0,
        border: 0,
        borderRadius: 0
      }}>
        <div style={{
          background: "#fff",
          borderRadius: 0,
          boxShadow: "none",
          padding: 36,
          width: "100%",
          maxWidth: 340,
          margin: 0,
          textAlign: "center",
          transition: "box-shadow 0.2s",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          height: "100%"
        }}>
          <h1 style={{ color: "#1a355e", marginBottom: 28, fontWeight: 800, fontSize: 32, letterSpacing: 1 }}>Know Your Customer</h1>
          <form style={{ display: "flex", flexDirection: "column", gap: 18, width: "100%", alignItems: "center" }} onSubmit={e => e.preventDefault()}>
            <input
              type="text"
              placeholder="Username"
              style={{
                padding: "14px 16px",
                borderRadius: 14,
                border: "1.5px solid #bcd0e5",
                fontSize: 17,
                outline: "none",
                background: "#f6fafd",
                transition: "border 0.2s",
                width: "90%",
                margin: "0 auto"
              }}
              autoComplete="username"
            />
            <input
              type="password"
              placeholder="Password"
              style={{
                padding: "14px 16px",
                borderRadius: 14,
                border: "1.5px solid #bcd0e5",
                fontSize: 17,
                outline: "none",
                background: "#f6fafd",
                transition: "border 0.2s",
                width: "90%",
                margin: "0 auto"
              }}
              autoComplete="current-password"
            />
            <button
              type="submit"
              style={{
                background: "#1a355e",
                color: "#fff",
                border: "none",
                borderRadius: 14,
                padding: "14px 0",
                fontSize: 18,
                fontWeight: 700,
                cursor: "pointer",
                marginTop: 6,
                boxShadow: "0 2px 8px 0 rgba(26,53,94,0.10)",
                letterSpacing: 0.5,
                transition: "background 0.2s",
                width: "90%",
                marginLeft: "auto",
                marginRight: "auto"
              }}
            >
              Login
            </button>
          </form>
          <div style={{ width: "100%", margin: "18px 0 0 0", display: "flex", alignItems: "center" }}>
            <div style={{ flex: 1, height: 1, background: "#e3e8f0" }} />
            <span style={{ margin: "0 12px", color: "#b0b8c9", fontWeight: 600, fontSize: 14 }}>OR</span>
            <div style={{ flex: 1, height: 1, background: "#e3e8f0" }} />
          </div>
          <button
            onClick={handleGenerateLink}
            disabled={loading}
            style={{
              background: "#3b7ddd",
              color: "#fff",
              border: "none",
              borderRadius: 14,
              padding: "14px 0",
              fontSize: 18,
              fontWeight: 700,
              cursor: loading ? "not-allowed" : "pointer",
              width: "90%",
              marginTop: 18,
              marginLeft: "auto",
              marginRight: "auto",
              boxShadow: "0 2px 8px 0 rgba(59,125,221,0.10)",
              letterSpacing: 0.5,
              transition: "background 0.2s"
            }}
          >
            {loading ? "Generating..." : "Login With VC"}
          </button>
          {/* QR/Expired/VC logic below, only show if QR is generated */}
          {qrCode && !expired && status !== "EXPIRED" && (
            <div style={{
              position: "fixed",
              top: 0,
              left: 0,
              width: "100vw",
              height: "100vh",
              background: "rgba(246,250,253,0.85)",
              backdropFilter: "blur(10px)",
              zIndex: 1000,
              display: "flex",
              alignItems: "center",
              justifyContent: "center"
            }}>
              <div style={{
                background: "#fff",
                borderRadius: 32,
                boxShadow: "0 8px 32px 0 rgba(59,125,221,0.13)",
                padding: 48,
                minWidth: 380,
                textAlign: "center",
                position: "relative"
              }}>
                <h3 style={{ color: "#1a355e", fontWeight: 700, fontSize: 26, marginBottom: 24 }}>Scan this QR Code</h3>
    <div style={{ background: '#fff', padding: 24, borderRadius: 20, display: 'inline-block' }}>
      <QRCode
        value={qrCode}
        size={360}
        bgColor="#ffffff"
        fgColor="#000000"
        style={{ width: 360, height: 360, display: 'block' }}
        level="H"
      />
    </div>
                {status === "ACTIVE" && (
                  <div style={{ marginTop: 22, color: "#3b7ddd", fontWeight: 500, fontSize: 18 }}>Waiting for VC submission...</div>
                )}
                <button
                  onClick={() => { setQrCode(null); setRequestId(null); setStatus(null); setExpired(false); }}
                  style={{
                    position: "absolute",
                    top: 16,
                    right: 16,
                    background: "#f6fafd",
                    border: "none",
                    borderRadius: "50%",
                    width: 36,
                    height: 36,
                    fontWeight: 700,
                    fontSize: 22,
                    color: "#3b7ddd",
                    cursor: "pointer",
                    boxShadow: "0 1px 4px 0 rgba(59,125,221,0.10)"
                  }}
                  aria-label="Close QR"
                >
                  ×
                </button>
              </div>
            </div>
          )}
          {(qrCode && (expired || status === "EXPIRED")) && (
            <div style={{ marginTop: 36 }}>
              <h3 style={{ color: "#d32f2f", fontWeight: 700, fontSize: 20 }}>QR Code Expired</h3>
              <button
                onClick={handleGenerateLink}
                style={{
                  background: "#3b7ddd",
                  color: "#fff",
                  border: "none",
                  borderRadius: 12,
                  padding: "14px 0",
                  fontSize: 19,
                  fontWeight: 700,
                  cursor: loading ? "not-allowed" : "pointer",
                  width: "100%",
                  marginTop: 14,
                  boxShadow: "0 2px 8px 0 rgba(59,125,221,0.10)",
                  letterSpacing: 0.5
                }}
              >
                Generate New QR
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default App;
