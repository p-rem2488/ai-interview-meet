import React from 'react'

export default function VideoCard({ title, streamRef, muted, onStartMonitoring, onStopMonitoring, isMonitoring, showControls, canvasRef }) {
  return (
    <div className="bg-slate-800 rounded-2xl overflow-hidden relative aspect-video shadow-lg group">
      <video
        ref={streamRef}
        autoPlay
        playsInline
        muted={muted}
        className="w-full h-full object-cover transform scale-x-[-1]"
      />

      {/* Detection Overlay */}
      <canvas
        ref={canvasRef}
        className="absolute inset-0 w-full h-full pointer-events-none transform scale-x-[-1]"
      />

      <div className="absolute top-4 left-4 bg-black/50 px-3 py-1 rounded-lg text-white text-sm backdrop-blur-sm">
        {title}
      </div>

      {/* Controls Overlay */}
      {showControls && (
        <div className="absolute bottom-4 left-0 right-0 flex justify-center gap-4 opacity-0 group-hover:opacity-100 transition-opacity duration-300">
          {!isMonitoring ? (
            <button
              onClick={onStartMonitoring}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-full shadow-lg font-medium transition-colors"
            >
              Start Monitoring
            </button>
          ) : (
            <button
              onClick={onStopMonitoring}
              className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-full shadow-lg font-medium transition-colors"
            >
              Stop Monitoring
            </button>
          )}
        </div>
      )}
    </div>
  )
}
